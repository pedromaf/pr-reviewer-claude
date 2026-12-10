using System;
using System.Drawing;
using System.Windows.Forms;

namespace PrReviewer.Launcher;

internal sealed class ChoiceDialog : Form
{
    private readonly CheckBox? _remember;

    private ChoiceDialog(string title, string message, string? warning, bool offerRemember, (string Text, DialogResult Result)[] buttons)
    {
        Text = title;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.CenterParent;
        BackColor = Theme.Surface;
        ForeColor = Theme.Text;
        Font = new Font("Segoe UI", 10f);
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Padding = new Padding(20);

        var layout = new FlowLayoutPanel
        {
            FlowDirection = FlowDirection.TopDown,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            WrapContents = false,
            Dock = DockStyle.Fill,
        };
        layout.Controls.Add(new Label { Text = message, AutoSize = true, MaximumSize = new Size(460, 0), Margin = new Padding(0, 0, 0, 12) });
        if (warning is not null)
        {
            layout.Controls.Add(new Label { Text = warning, AutoSize = true, MaximumSize = new Size(460, 0), ForeColor = Theme.Warning, Margin = new Padding(0, 0, 0, 12) });
        }
        if (offerRemember)
        {
            _remember = new CheckBox { Text = Texts.Remember, AutoSize = true, Margin = new Padding(0, 0, 0, 16) };
            layout.Controls.Add(_remember);
        }

        var row = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, WrapContents = false, Anchor = AnchorStyles.Right, Margin = Padding.Empty };
        for (var index = buttons.Length - 1; index >= 0; index--)
        {
            var (text, result) = buttons[index];
            var button = new Button
            {
                Text = text,
                DialogResult = result,
                AutoSize = true,
                Padding = new Padding(10, 4, 10, 4),
                FlatStyle = FlatStyle.Flat,
                BackColor = index == 0 ? Theme.Accent : Theme.Button,
                ForeColor = Theme.Text,
                Margin = new Padding(8, 0, 0, 0),
            };
            button.FlatAppearance.BorderColor = Theme.Border;
            row.Controls.Add(button);
            if (index == 0) AcceptButton = button;
            if (result == DialogResult.Cancel) CancelButton = button;
        }
        layout.Controls.Add(row);
        Controls.Add(layout);
    }

    public bool Remembered => _remember?.Checked == true;

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        Theme.DarkTitleBar(Handle);
    }

    public static (DialogResult Result, bool Remember) AskClose(IWin32Window? owner, bool agentsBusy)
    {
        using var dialog = new ChoiceDialog(Texts.CloseTitle, Texts.CloseQuestion, agentsBusy ? Texts.AgentsBusy : null, true, new[]
        {
            (Texts.KeepRunning, DialogResult.Yes),
            (Texts.Quit, DialogResult.No),
            (Texts.Cancel, DialogResult.Cancel),
        });
        if (owner is null) dialog.StartPosition = FormStartPosition.CenterScreen;
        var result = dialog.ShowDialog(owner);
        return (result, dialog.Remembered);
    }

    public static bool ConfirmQuit(IWin32Window? owner, bool agentsBusy)
    {
        using var dialog = new ChoiceDialog(Texts.QuitTitle, Texts.QuitQuestion, agentsBusy ? Texts.AgentsBusy : null, false, new[]
        {
            (Texts.Quit, DialogResult.Yes),
            (Texts.Cancel, DialogResult.Cancel),
        });
        if (owner is null) dialog.StartPosition = FormStartPosition.CenterScreen;
        return dialog.ShowDialog(owner) == DialogResult.Yes;
    }
}
