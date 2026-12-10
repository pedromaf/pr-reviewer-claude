using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PrReviewer.Launcher;

internal static class Theme
{
    public static readonly Color Background = Color.FromArgb(20, 20, 20);
    public static readonly Color Surface = Color.FromArgb(31, 31, 31);
    public static readonly Color Button = Color.FromArgb(48, 48, 48);
    public static readonly Color Hover = Color.FromArgb(56, 56, 56);
    public static readonly Color Border = Color.FromArgb(70, 70, 70);
    public static readonly Color Accent = Color.FromArgb(22, 104, 220);
    public static readonly Color Text = Color.FromArgb(230, 230, 230);
    public static readonly Color Muted = Color.FromArgb(200, 200, 200);
    public static readonly Color Warning = Color.FromArgb(250, 173, 20);

    public static readonly Color WindowBorder = Color.FromArgb(48, 48, 48);
    public static readonly Color LightWindowBorder = Color.FromArgb(217, 217, 217);

    private const int DarkTitleBarAttribute = 20;
    private const int BorderColorAttribute = 34;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public static void DarkTitleBar(IntPtr handle)
    {
        var dark = 1;
        DwmSetWindowAttribute(handle, DarkTitleBarAttribute, ref dark, sizeof(int));
    }

    public static void WindowFrame(IntPtr handle, bool dark)
    {
        var mode = dark ? 1 : 0;
        DwmSetWindowAttribute(handle, DarkTitleBarAttribute, ref mode, sizeof(int));
        var border = dark ? WindowBorder : LightWindowBorder;
        var colorRef = border.R | (border.G << 8) | (border.B << 16);
        DwmSetWindowAttribute(handle, BorderColorAttribute, ref colorRef, sizeof(int));
    }

    public sealed class MenuColors : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground => Surface;
        public override Color MenuBorder => Border;
        public override Color MenuItemBorder => Hover;
        public override Color MenuItemSelected => Hover;
        public override Color MenuItemSelectedGradientBegin => Hover;
        public override Color MenuItemSelectedGradientEnd => Hover;
        public override Color ImageMarginGradientBegin => Surface;
        public override Color ImageMarginGradientMiddle => Surface;
        public override Color ImageMarginGradientEnd => Surface;
        public override Color SeparatorDark => Border;
        public override Color SeparatorLight => Surface;
        public override Color CheckBackground => Hover;
        public override Color CheckSelectedBackground => Hover;
        public override Color CheckPressedBackground => Hover;
    }
}
