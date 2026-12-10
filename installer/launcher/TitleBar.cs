using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PrReviewer.Launcher;

internal sealed class TitleBarPalette
{
    public static readonly TitleBarPalette Dark = new(
        background: Color.FromArgb(20, 20, 20),
        text: Color.FromArgb(217, 217, 217),
        inactiveText: Color.FromArgb(115, 115, 115),
        hover: Color.FromArgb(40, 40, 40),
        pressed: Color.FromArgb(52, 52, 52),
        danger: Color.FromArgb(220, 68, 70),
        dangerPressed: Color.FromArgb(180, 52, 54));

    public static readonly TitleBarPalette Light = new(
        background: Color.FromArgb(255, 255, 255),
        text: Color.FromArgb(38, 38, 38),
        inactiveText: Color.FromArgb(160, 160, 160),
        hover: Color.FromArgb(240, 240, 240),
        pressed: Color.FromArgb(228, 228, 228),
        danger: Color.FromArgb(255, 77, 79),
        dangerPressed: Color.FromArgb(217, 54, 62));

    private TitleBarPalette(Color background, Color text, Color inactiveText, Color hover, Color pressed, Color danger, Color dangerPressed)
    {
        Background = background;
        Text = text;
        InactiveText = inactiveText;
        Hover = hover;
        Pressed = pressed;
        Danger = danger;
        DangerPressed = dangerPressed;
    }

    public Color Background { get; }
    public Color Text { get; }
    public Color InactiveText { get; }
    public Color Hover { get; }
    public Color Pressed { get; }
    public Color Danger { get; }
    public Color DangerPressed { get; }
}

internal enum CaptionGlyph
{
    Minimize,
    Maximize,
    Restore,
    Close,
}

internal sealed class TitleBar : Control
{
    public const int BarHeight = 36;

    private const int WM_NCHITTEST = 0x0084;
    private const int WM_SYSCOMMAND = 0x0112;
    private const int HTTRANSPARENT = -1;
    private const int SC_MINIMIZE = 0xF020;
    private const int SC_MAXIMIZE = 0xF030;
    private const int SC_RESTORE = 0xF120;
    private const int SC_CLOSE = 0xF060;
    private const int ButtonWidth = 40;
    private const int ButtonHeight = 28;
    private const int ButtonGap = 4;
    private const int EdgeGap = 6;

    private readonly Form _window;
    private readonly Bitmap? _icon;
    private readonly CaptionButton _minimize;
    private readonly CaptionButton _maximize;
    private readonly CaptionButton _close;
    private TitleBarPalette _palette = TitleBarPalette.Dark;
    private bool _active = true;

    public TitleBar(Form window, Icon? icon)
    {
        _window = window;
        _icon = icon is null ? null : new Icon(icon, 16, 16).ToBitmap();
        _minimize = new CaptionButton(CaptionGlyph.Minimize, danger: false, () => SystemCommand(SC_MINIMIZE));
        _maximize = new CaptionButton(CaptionGlyph.Maximize, danger: false, () => SystemCommand(_window.WindowState == FormWindowState.Maximized ? SC_RESTORE : SC_MAXIMIZE));
        _close = new CaptionButton(CaptionGlyph.Close, danger: true, () => SystemCommand(SC_CLOSE));
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        Dock = DockStyle.Top;
        Height = BarHeight;
        TabStop = false;
        Font = new Font("Segoe UI", 9f);

        Controls.Add(_minimize);
        Controls.Add(_maximize);
        Controls.Add(_close);
    }

    public void SetPalette(TitleBarPalette palette)
    {
        _palette = palette;
        foreach (var button in Buttons) button.Palette = palette;
        Invalidate();
    }

    public void SetActive(bool active)
    {
        _active = active;
        foreach (var button in Buttons) button.WindowActive = active;
        Invalidate();
    }

    public void SetMaximized(bool maximized) =>
        _maximize.Glyph = maximized ? CaptionGlyph.Restore : CaptionGlyph.Maximize;

    public bool IsOverButton(Point screenPoint)
    {
        foreach (var button in Buttons)
        {
            if (button.RectangleToScreen(button.ClientRectangle).Contains(screenPoint)) return true;
        }
        return false;
    }

    private CaptionButton[] Buttons => [_minimize, _maximize, _close];

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCHITTEST)
        {
            m.Result = (IntPtr)HTTRANSPARENT;
            return;
        }
        base.WndProc(ref m);
    }

    protected override void OnLayout(LayoutEventArgs levent)
    {
        base.OnLayout(levent);
        var top = (Height - ButtonHeight) / 2;
        var right = Width - EdgeGap;
        foreach (var button in new[] { _close, _maximize, _minimize })
        {
            right -= ButtonWidth;
            button.SetBounds(right, top, ButtonWidth, ButtonHeight);
            right -= ButtonGap;
        }
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.Clear(_palette.Background);
        var x = 12;
        if (_icon is not null)
        {
            e.Graphics.DrawImage(_icon, x, (Height - 16) / 2, 16, 16);
            x += 16 + 8;
        }
        var color = _active ? _palette.Text : _palette.InactiveText;
        var textArea = new Rectangle(x, 0, Math.Max(0, _minimize.Left - x - 8), Height);
        TextRenderer.DrawText(e.Graphics, _window.Text, Font, textArea, color, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _icon?.Dispose();
        base.Dispose(disposing);
    }

    private void SystemCommand(int command) =>
        PostMessage(_window.Handle, WM_SYSCOMMAND, (IntPtr)command, IntPtr.Zero);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
}

internal sealed class CaptionButton : Control
{
    private const float GlyphSize = 10f;

    private readonly bool _danger;
    private readonly Action _press;
    private CaptionGlyph _glyph;
    private TitleBarPalette _palette = TitleBarPalette.Dark;
    private bool _windowActive = true;
    private bool _hover;
    private bool _pressed;

    public CaptionButton(CaptionGlyph glyph, bool danger, Action press)
    {
        _glyph = glyph;
        _danger = danger;
        _press = press;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        SetStyle(ControlStyles.Selectable, false);
        TabStop = false;
    }

    public CaptionGlyph Glyph
    {
        get => _glyph;
        set
        {
            if (_glyph == value) return;
            _glyph = value;
            Invalidate();
        }
    }

    public TitleBarPalette Palette
    {
        set
        {
            _palette = value;
            Invalidate();
        }
    }

    public bool WindowActive
    {
        set
        {
            _windowActive = value;
            Invalidate();
        }
    }

    protected override void OnMouseEnter(EventArgs e)
    {
        _hover = true;
        Invalidate();
        base.OnMouseEnter(e);
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        _hover = false;
        _pressed = false;
        Invalidate();
        base.OnMouseLeave(e);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button == MouseButtons.Left) _pressed = true;
        Invalidate();
        base.OnMouseDown(e);
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        var pressed = _pressed;
        _pressed = false;
        Invalidate();
        base.OnMouseUp(e);
        if (pressed && e.Button == MouseButtons.Left && ClientRectangle.Contains(e.Location)) _press();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var graphics = e.Graphics;
        graphics.Clear(_palette.Background);
        graphics.SmoothingMode = SmoothingMode.AntiAlias;

        var glyphColor = _windowActive || _hover ? _palette.Text : _palette.InactiveText;
        if (_hover || _pressed)
        {
            var fill = _danger
                ? (_pressed ? _palette.DangerPressed : _palette.Danger)
                : (_pressed ? _palette.Pressed : _palette.Hover);
            using var background = new SolidBrush(fill);
            using var shape = RoundedRectangle(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), 6f);
            graphics.FillPath(background, shape);
            if (_danger) glyphColor = Color.White;
        }

        using var pen = new Pen(glyphColor, 1f) { StartCap = LineCap.Round, EndCap = LineCap.Round };
        var left = (float)Math.Floor((Width - GlyphSize) / 2f) + 0.5f;
        var top = (float)Math.Floor((Height - GlyphSize) / 2f) + 0.5f;
        var box = new RectangleF(left, top, GlyphSize, GlyphSize);

        switch (_glyph)
        {
            case CaptionGlyph.Minimize:
                graphics.DrawLine(pen, box.Left, box.Top + GlyphSize / 2f, box.Right, box.Top + GlyphSize / 2f);
                break;
            case CaptionGlyph.Maximize:
                using (var square = RoundedRectangle(box, 2f)) graphics.DrawPath(pen, square);
                break;
            case CaptionGlyph.Restore:
                var front = new RectangleF(box.Left, box.Top + 2f, GlyphSize - 2f, GlyphSize - 2f);
                var back = new RectangleF(box.Left + 2f, box.Top, GlyphSize - 2f, GlyphSize - 2f);
                using (var frontShape = RoundedRectangle(front, 1.5f))
                using (var backShape = RoundedRectangle(back, 1.5f))
                {
                    graphics.DrawPath(pen, frontShape);
                    var clip = graphics.Clip;
                    var hole = front;
                    hole.Inflate(1f, 1f);
                    graphics.SetClip(hole, CombineMode.Exclude);
                    graphics.DrawPath(pen, backShape);
                    graphics.Clip = clip;
                }
                break;
            case CaptionGlyph.Close:
                graphics.DrawLine(pen, box.Left, box.Top, box.Right, box.Bottom);
                graphics.DrawLine(pen, box.Right, box.Top, box.Left, box.Bottom);
                break;
        }
    }

    private static GraphicsPath RoundedRectangle(RectangleF bounds, float radius)
    {
        var diameter = radius * 2f;
        var path = new GraphicsPath();
        path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
        path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
        path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
        path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
        path.CloseFigure();
        return path;
    }
}
