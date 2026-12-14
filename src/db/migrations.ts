export type Migration = {
  name: string;
  sql: string;
};

export const migrations: readonly Migration[] = [
  {
    name: "0001-initial-schema",
    sql: `
      CREATE TABLE connection (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        provider        TEXT    NOT NULL CHECK (provider IN ('bitbucket', 'github')),
        host            TEXT    NOT NULL,
        workspace       TEXT    NOT NULL,
        label           TEXT    NOT NULL,
        identity_ref    TEXT    NOT NULL,
        identity_name   TEXT,
        token           TEXT    NOT NULL,
        token_set_at    TEXT    NOT NULL,
        created_at      TEXT    NOT NULL,
        UNIQUE (provider, host, workspace)
      );

      CREATE TABLE repository (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id   INTEGER NOT NULL REFERENCES connection(id) ON DELETE CASCADE,
        name            TEXT    NOT NULL,
        base_branch     TEXT    NOT NULL,
        active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        removed_at      TEXT,
        created_at      TEXT    NOT NULL,
        UNIQUE (connection_id, name)
      );

      CREATE TABLE pull_request (
        repository_id   INTEGER NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
        number          INTEGER NOT NULL,
        title           TEXT    NOT NULL,
        author_ref      TEXT    NOT NULL,
        author_name     TEXT,
        source_branch   TEXT    NOT NULL,
        target_branch   TEXT    NOT NULL,
        head            TEXT    NOT NULL,
        url             TEXT    NOT NULL,
        draft           INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1)),
        state           TEXT    NOT NULL CHECK (state IN ('open', 'merged', 'closed')),
        created_at      TEXT    NOT NULL,
        updated_at      TEXT,
        seen_at         TEXT    NOT NULL,
        PRIMARY KEY (repository_id, number)
      );

      CREATE INDEX pull_request_state ON pull_request (state, repository_id);

      CREATE TABLE pr_reviewer (
        repository_id   INTEGER NOT NULL,
        number          INTEGER NOT NULL,
        user_ref        TEXT    NOT NULL,
        user_name       TEXT,
        verdict         TEXT    CHECK (verdict IN ('approved', 'changes_requested')),
        updated_at      TEXT,
        PRIMARY KEY (repository_id, number, user_ref),
        FOREIGN KEY (repository_id, number)
          REFERENCES pull_request(repository_id, number) ON DELETE CASCADE
      );

      CREATE TABLE review (
        repository_id   INTEGER NOT NULL,
        number          INTEGER NOT NULL,
        reviewed_at     TEXT    NOT NULL,
        reviewed_head   TEXT    NOT NULL,
        head_source     TEXT    NOT NULL DEFAULT 'author'
                        CHECK (head_source IN ('author', 'sync')),
        my_verdict      TEXT    CHECK (my_verdict IN ('approved', 'changes_requested')),
        PRIMARY KEY (repository_id, number),
        FOREIGN KEY (repository_id, number)
          REFERENCES pull_request(repository_id, number) ON DELETE CASCADE
      );

      CREATE TABLE review_comment (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        repository_id   INTEGER NOT NULL,
        number          INTEGER NOT NULL,
        external_id     TEXT    NOT NULL,
        path            TEXT,
        line            INTEGER,
        body            TEXT    NOT NULL,
        posted_at       TEXT    NOT NULL,
        resolved        INTEGER CHECK (resolved IN (0, 1)),
        blocking        INTEGER CHECK (blocking IN (0, 1)),
        UNIQUE (repository_id, external_id),
        FOREIGN KEY (repository_id, number)
          REFERENCES pull_request(repository_id, number) ON DELETE CASCADE
      );

      CREATE TABLE merge_check (
        repository_id   INTEGER NOT NULL,
        number          INTEGER NOT NULL,
        conflict        TEXT    NOT NULL CHECK (conflict IN ('clean', 'conflict', 'unknown')),
        commits_behind  INTEGER,
        checked_at      TEXT    NOT NULL,
        PRIMARY KEY (repository_id, number),
        FOREIGN KEY (repository_id, number)
          REFERENCES pull_request(repository_id, number) ON DELETE CASCADE
      );

      CREATE TABLE event (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        repository_id   INTEGER NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
        number          INTEGER,
        type            TEXT    NOT NULL,
        at              TEXT    NOT NULL,
        detail          TEXT
      );

      CREATE INDEX event_by_pr ON event (repository_id, number, at);

      CREATE TABLE rule (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        type            TEXT    NOT NULL CHECK (type IN ('filter', 'conduct', 'gate')),
        scope           TEXT    NOT NULL CHECK (scope IN ('global', 'connection', 'repository')),
        scope_id        INTEGER,
        key             TEXT,
        params          TEXT,
        body            TEXT,
        enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        rationale       TEXT,
        since           TEXT,
        created_at      TEXT    NOT NULL,
        updated_at      TEXT    NOT NULL,
        CHECK (scope = 'global' OR scope_id IS NOT NULL),
        CHECK (type <> 'conduct' OR body IS NOT NULL),
        CHECK (type = 'conduct' OR key IS NOT NULL)
      );

      CREATE INDEX rule_lookup ON rule (type, scope, scope_id, enabled);
    `,
  },
  {
    name: "0002-head-commit-date",
    sql: `
      ALTER TABLE pull_request ADD COLUMN head_committed_at TEXT;
    `,
  },
  {
    name: "0003-settings",
    sql: `
      CREATE TABLE setting (
        key             TEXT    PRIMARY KEY,
        value           TEXT    NOT NULL,
        updated_at      TEXT    NOT NULL
      );
    `,
  },
  {
    name: "0004-purge-hidden-repositories",
    sql: `
      DELETE FROM rule
       WHERE scope = 'repository'
         AND scope_id IN (SELECT id FROM repository WHERE removed_at IS NOT NULL);
      DELETE FROM repository WHERE removed_at IS NOT NULL;
    `,
  },
  {
    name: "0005-rules-per-repository",
    sql: `
      DELETE FROM rule WHERE scope <> 'repository';

      INSERT INTO rule (type, scope, scope_id, key, params, enabled, created_at, updated_at)
      SELECT 'filter', 'repository', r.id, 'target_branch',
             json_object('value', CASE
               WHEN EXISTS (SELECT 1 FROM rule o
                             WHERE o.scope = 'repository' AND o.scope_id = r.id
                               AND o.key = 'target_is_base' AND json_extract(o.params, '$.value') = 0)
               THEN '' ELSE r.base_branch END),
             1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM repository r;

      INSERT INTO rule (type, scope, scope_id, key, params, enabled, created_at, updated_at)
      SELECT 'filter', 'repository', o.scope_id, 'max_reviewers', json_object('value', 0),
             1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM rule o
       WHERE o.scope = 'repository' AND o.key = 'one_reviewer' AND json_extract(o.params, '$.value') = 0;

      DELETE FROM rule WHERE key IN ('target_is_base', 'one_reviewer');

      ALTER TABLE repository DROP COLUMN base_branch;
    `,
  },
  {
    name: "0006-agent-runs",
    sql: `
      CREATE TABLE agent_run (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        repository_id   INTEGER NOT NULL,
        number          INTEGER NOT NULL,
        mode            TEXT    NOT NULL CHECK (mode IN ('review', 'rereview')),
        head            TEXT,
        status          TEXT    NOT NULL CHECK (status IN
                          ('queued', 'running', 'done', 'needs_you', 'skipped', 'stale', 'failed', 'cancelled')),
        rehearsal       INTEGER NOT NULL CHECK (rehearsal IN (0, 1)),
        decision        TEXT    CHECK (decision IN ('request_changes', 'approve', 'needs_you')),
        summary         TEXT,
        reason          TEXT,
        error           TEXT,
        model           TEXT,
        cost_usd        REAL,
        created_at      TEXT    NOT NULL,
        started_at      TEXT,
        finished_at     TEXT,
        FOREIGN KEY (repository_id, number)
          REFERENCES pull_request(repository_id, number) ON DELETE CASCADE
      );

      CREATE INDEX agent_run_by_pr ON agent_run (repository_id, number, id);

      CREATE TABLE agent_run_event (
        run_id          INTEGER NOT NULL REFERENCES agent_run(id) ON DELETE CASCADE,
        seq             INTEGER NOT NULL,
        at              TEXT    NOT NULL,
        pass            TEXT    NOT NULL CHECK (pass IN ('prepare', 'review', 'verify', 'decide')),
        kind            TEXT    NOT NULL,
        detail          TEXT,
        PRIMARY KEY (run_id, seq)
      );

      CREATE TABLE agent_comment (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id          INTEGER NOT NULL REFERENCES agent_run(id) ON DELETE CASCADE,
        path            TEXT,
        line            INTEGER,
        body            TEXT    NOT NULL,
        blocking        INTEGER NOT NULL CHECK (blocking IN (0, 1)),
        evidence        TEXT,
        status          TEXT    NOT NULL CHECK (status IN ('kept', 'dropped', 'fixed', 'posted', 'failed')),
        note            TEXT,
        external_id     TEXT
      );
    `,
  },
  {
    name: "0007-agent-replies",
    sql: `
      ALTER TABLE agent_comment ADD COLUMN in_reply_to TEXT;
      ALTER TABLE agent_comment ADD COLUMN thread_status TEXT
        CHECK (thread_status IN ('fixed', 'author_right', 'still_open'));
    `,
  },
  {
    name: "0008-agent-decisions",
    sql: `
      ALTER TABLE agent_comment ADD COLUMN choice TEXT NOT NULL DEFAULT 'pending'
        CHECK (choice IN ('pending', 'approved', 'rejected'));
      ALTER TABLE agent_run ADD COLUMN parent_run_id INTEGER REFERENCES agent_run(id) ON DELETE SET NULL;
      ALTER TABLE agent_run ADD COLUMN person_note TEXT;
      ALTER TABLE agent_run ADD COLUMN agent_reply TEXT;
      ALTER TABLE agent_run ADD COLUMN threads TEXT;
      ALTER TABLE agent_run ADD COLUMN applied_at TEXT;
    `,
  },
  {
    name: "0009-agent-pause",
    sql: `
      ALTER TABLE agent_run ADD COLUMN paused_at TEXT;
      ALTER TABLE agent_run ADD COLUMN sessions TEXT;
      ALTER TABLE agent_run ADD COLUMN outputs TEXT;
    `,
  },
  {
    name: "0010-notifications",
    sql: `
      CREATE TABLE notification (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        kind            TEXT    NOT NULL CHECK (kind IN ('needs_you', 'queue_done', 'to_review')),
        repository_id   INTEGER REFERENCES repository(id) ON DELETE CASCADE,
        number          INTEGER,
        label           TEXT,
        detail          TEXT,
        created_at      TEXT    NOT NULL,
        read_at         TEXT
      );

      CREATE INDEX notification_unread ON notification (read_at, kind, repository_id, number);
    `,
  },
  {
    name: "0011-agent-environment",
    sql: `
      CREATE TABLE agent_environment (
        repository_id   INTEGER PRIMARY KEY REFERENCES repository(id) ON DELETE CASCADE,
        compose         TEXT    NOT NULL,
        service         TEXT    NOT NULL,
        setup_command   TEXT,
        setup_triggers  TEXT,
        test_command    TEXT    NOT NULL,
        focused_command TEXT,
        junit_path      TEXT,
        updated_at      TEXT    NOT NULL
      );
    `,
  },
  {
    name: "0012-author-agent",
    sql: `
      ALTER TABLE agent_environment ADD COLUMN instructions TEXT;

      CREATE TABLE author_run (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        repository_id   INTEGER NOT NULL,
        number          INTEGER NOT NULL,
        status          TEXT    NOT NULL CHECK (status IN ('queued', 'running', 'needs_you', 'done', 'unable', 'stale', 'failed', 'cancelled')),
        rehearsal       INTEGER NOT NULL,
        start_head      TEXT,
        result_head     TEXT,
        branch          TEXT,
        work            TEXT,
        baseline        TEXT,
        final           TEXT,
        commits         TEXT,
        summary         TEXT,
        reason          TEXT,
        error           TEXT,
        model           TEXT,
        cost_usd        REAL,
        sessions        TEXT,
        outputs         TEXT,
        paused_at       TEXT,
        created_at      TEXT    NOT NULL,
        started_at      TEXT,
        finished_at     TEXT,
        applied_at      TEXT,
        FOREIGN KEY (repository_id, number)
          REFERENCES pull_request(repository_id, number) ON DELETE CASCADE
      );

      CREATE INDEX author_run_pull_request ON author_run (repository_id, number, id);

      CREATE TABLE author_run_event (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id          INTEGER NOT NULL REFERENCES author_run(id) ON DELETE CASCADE,
        at              TEXT    NOT NULL,
        pass            TEXT    NOT NULL,
        kind            TEXT    NOT NULL,
        detail          TEXT
      );

      CREATE TABLE author_reply (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id          INTEGER NOT NULL REFERENCES author_run(id) ON DELETE CASCADE,
        thread_id       TEXT    NOT NULL,
        path            TEXT,
        line            INTEGER,
        outcome         TEXT    NOT NULL CHECK (outcome IN ('fixed', 'disagree', 'question')),
        body            TEXT    NOT NULL,
        status          TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'dropped', 'posted', 'failed')),
        choice          TEXT    NOT NULL DEFAULT 'pending' CHECK (choice IN ('pending', 'approved', 'rejected')),
        note            TEXT,
        external_id     TEXT
      );

      CREATE TABLE notification_next (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        kind            TEXT    NOT NULL CHECK (kind IN ('needs_you', 'queue_done', 'to_review', 'author_needs_you', 'author_unable', 'author_done')),
        repository_id   INTEGER REFERENCES repository(id) ON DELETE CASCADE,
        number          INTEGER,
        label           TEXT,
        detail          TEXT,
        created_at      TEXT    NOT NULL,
        read_at         TEXT
      );
      INSERT INTO notification_next SELECT * FROM notification;
      DROP TABLE notification;
      ALTER TABLE notification_next RENAME TO notification;
      CREATE INDEX notification_unread ON notification (read_at, kind, repository_id, number);
    `,
  },
  {
    name: "0013-authored-at",
    sql: `
      ALTER TABLE pull_request ADD COLUMN authored_at TEXT;
    `,
  },
  {
    name: "0014-event-log",
    sql: `
      ALTER TABLE event ADD COLUMN actor TEXT;
      ALTER TABLE event ADD COLUMN title TEXT;
      ALTER TABLE event ADD COLUMN author TEXT;
      ALTER TABLE event ADD COLUMN url TEXT;
      ALTER TABLE event ADD COLUMN source_branch TEXT;
      ALTER TABLE event ADD COLUMN target_branch TEXT;

      UPDATE event SET
        title = (SELECT p.title FROM pull_request p WHERE p.repository_id = event.repository_id AND p.number = event.number),
        author = (SELECT COALESCE(p.author_name, p.author_ref) FROM pull_request p WHERE p.repository_id = event.repository_id AND p.number = event.number),
        url = (SELECT p.url FROM pull_request p WHERE p.repository_id = event.repository_id AND p.number = event.number),
        source_branch = (SELECT p.source_branch FROM pull_request p WHERE p.repository_id = event.repository_id AND p.number = event.number),
        target_branch = (SELECT p.target_branch FROM pull_request p WHERE p.repository_id = event.repository_id AND p.number = event.number),
        actor = CASE
          WHEN detail LIKE '%by the agent' THEN 'agent'
          WHEN type IN ('discovered', 'head_changed', 'departed') THEN 'sync'
          ELSE 'me'
        END;

      UPDATE event SET detail = REPLACE(REPLACE(REPLACE(detail, ' replies by the agent', ''), ' commits by the agent', ''), ' by the agent', '')
        WHERE detail LIKE '%by the agent';
      UPDATE event SET detail = NULL WHERE detail = 'by the agent' OR detail = '';

      CREATE INDEX event_by_repository ON event (repository_id, id);
    `,
  },
  {
    name: "0015-notice-sent",
    sql: `
      CREATE TABLE notice_sent (
        key TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL
      );
    `,
  },
  {
    name: "0016-identity-per-repository",
    sql: `
      ALTER TABLE agent_environment ADD COLUMN commit_name TEXT;
      ALTER TABLE agent_environment ADD COLUMN commit_email TEXT;

      UPDATE agent_environment SET
        commit_name = NULLIF((SELECT json_extract(s.value, '$') FROM setting s WHERE s.key = 'author_commit_name'), ''),
        commit_email = NULLIF((SELECT json_extract(s.value, '$') FROM setting s WHERE s.key = 'author_commit_email'), '');
      DELETE FROM setting WHERE key IN ('author_commit_name', 'author_commit_email');

      UPDATE event SET actor = CASE
          WHEN type = 'pushed' THEN 'author_agent'
          WHEN type = 'commented' AND EXISTS (
            SELECT 1 FROM repository r JOIN connection c ON c.id = r.connection_id
            WHERE r.id = event.repository_id AND (event.author = c.identity_name OR event.author = c.identity_ref)
          ) THEN 'author_agent'
          ELSE 'reviewer_agent'
        END
        WHERE actor = 'agent';
    `,
  },
  {
    name: "0017-fork-pull-requests",
    sql: `
      ALTER TABLE pull_request ADD COLUMN fork INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    name: "0018-autonomous-repositories",
    sql: `
      ALTER TABLE repository ADD COLUMN autonomous INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    name: "0019-comment-doubt",
    sql: `
      ALTER TABLE agent_comment ADD COLUMN doubt TEXT;
    `,
  },
  {
    name: "0020-usage-records",
    sql: `
      CREATE TABLE usage_record (
        id                    INTEGER PRIMARY KEY,
        at                    TEXT NOT NULL,
        agent                 TEXT NOT NULL CHECK (agent IN ('reviewer', 'author')),
        run_id                INTEGER NOT NULL,
        repository            TEXT NOT NULL,
        number                INTEGER NOT NULL,
        pass                  TEXT NOT NULL,
        model                 TEXT NOT NULL,
        input_tokens          INTEGER NOT NULL,
        output_tokens         INTEGER NOT NULL,
        cache_read_tokens     INTEGER NOT NULL,
        cache_creation_tokens INTEGER NOT NULL,
        cost_usd              REAL NOT NULL
      );
      CREATE INDEX usage_record_at ON usage_record (at);
    `,
  },
  {
    name: "0021-requested-reviewer",
    sql: `
      ALTER TABLE pr_reviewer ADD COLUMN requested INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    name: "0022-run-failure",
    sql: `
      ALTER TABLE agent_run ADD COLUMN failure TEXT;
      ALTER TABLE author_run ADD COLUMN failure TEXT;
    `,
  },
  {
    name: "0023-author-work-key",
    sql: `
      ALTER TABLE author_run ADD COLUMN work_key TEXT;
    `,
  },
  {
    name: "0024-event-actor-name",
    sql: `
      ALTER TABLE event ADD COLUMN actor_name TEXT;
    `,
  },
  {
    name: "0025-reviewer-commented-at",
    sql: `
      ALTER TABLE pr_reviewer ADD COLUMN commented_at TEXT;
      ALTER TABLE pr_reviewer ADD COLUMN comments_checked_on TEXT;
    `,
  },
];
