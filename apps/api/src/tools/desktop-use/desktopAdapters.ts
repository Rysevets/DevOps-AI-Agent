import { access, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { execa } from "execa";

export interface DesktopState {
  platform: NodeJS.Platform;
  sessionType?: string;
  desktopSession?: string;
  activeWindow?: string;
  windows?: string[];
  availableBackends: Record<string, boolean>;
}

export interface DesktopAdapter {
  getState(): Promise<DesktopState>;
  screenshot(path: string): Promise<string>;
  click(x: number, y: number): Promise<string>;
  typeText(text: string): Promise<string>;
  key(key: string): Promise<string>;
}

export function createDesktopAdapter(): DesktopAdapter {
  if (process.platform === "linux") return new LinuxDesktopAdapter();
  if (process.platform === "darwin") return new MacDesktopAdapter();
  if (process.platform === "win32") return new WindowsDesktopAdapter();
  return new UnsupportedDesktopAdapter();
}

class LinuxDesktopAdapter implements DesktopAdapter {
  async getState(): Promise<DesktopState> {
    const [xdotool, gnomeScreenshot, wmctrl] = await Promise.all([existsCommand("xdotool"), existsCommand("gnome-screenshot"), existsCommand("wmctrl")]);
    const activeWindow = xdotool ? await execa("xdotool", ["getactivewindow", "getwindowname"], { reject: false }).then((r) => r.stdout).catch(() => undefined) : undefined;
    const windows = wmctrl ? await execa("wmctrl", ["-l"], { reject: false }).then((r) => r.stdout.split("\n").filter(Boolean).slice(0, 100)).catch(() => []) : [];
    return {
      platform: "linux",
      sessionType: process.env.XDG_SESSION_TYPE,
      desktopSession: process.env.DESKTOP_SESSION,
      activeWindow,
      windows,
      availableBackends: { xdotool, gnomeScreenshot, wmctrl }
    };
  }

  async screenshot(path: string) {
    await mkdir(dirname(path), { recursive: true });
    if (await existsCommand("gnome-screenshot")) {
      await execa("gnome-screenshot", ["-f", path]);
      return `Screenshot saved: ${path}`;
    }
    if (await existsCommand("scrot")) {
      await execa("scrot", [path]);
      return `Screenshot saved: ${path}`;
    }
    if (await existsCommand("import")) {
      await execa("import", ["-window", "root", path]);
      return `Screenshot saved: ${path}`;
    }
    throw new Error("No Linux screenshot backend found. Install gnome-screenshot, scrot, or imagemagick.");
  }

  async click(x: number, y: number) {
    await requireCommand("xdotool", "Linux desktop click requires xdotool.");
    await execa("xdotool", ["mousemove", String(x), String(y), "click", "1"]);
    return `Clicked at ${x},${y}`;
  }

  async typeText(text: string) {
    await requireCommand("xdotool", "Linux desktop typing requires xdotool.");
    await execa("xdotool", ["type", "--delay", "10", text]);
    return "Typed text";
  }

  async key(key: string) {
    await requireCommand("xdotool", "Linux desktop key presses require xdotool.");
    await execa("xdotool", ["key", key]);
    return `Pressed ${key}`;
  }
}

class MacDesktopAdapter implements DesktopAdapter {
  async getState(): Promise<DesktopState> {
    const activeWindow = await execa("osascript", ["-e", 'tell application "System Events" to get name of first application process whose frontmost is true'], { reject: false })
      .then((r) => r.stdout)
      .catch(() => undefined);
    return { platform: "darwin", activeWindow, windows: [], availableBackends: { screencapture: true, osascript: true } };
  }

  async screenshot(path: string) {
    await mkdir(dirname(path), { recursive: true });
    await execa("screencapture", ["-x", path]);
    return `Screenshot saved: ${path}`;
  }

  async click(x: number, y: number) {
    await execa("osascript", ["-e", `tell application "System Events" to click at {${x}, ${y}}`]);
    return `Clicked at ${x},${y}`;
  }

  async typeText(text: string) {
    await execa("osascript", ["-e", `tell application "System Events" to keystroke ${JSON.stringify(text)}`]);
    return "Typed text";
  }

  async key(key: string) {
    await execa("osascript", ["-e", `tell application "System Events" to key code ${macKeyCode(key)}`]);
    return `Pressed ${key}`;
  }
}

class WindowsDesktopAdapter implements DesktopAdapter {
  async getState(): Promise<DesktopState> {
    const activeWindow = await powershell(`Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Win {
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@; $sb = New-Object System.Text.StringBuilder 512; [Win]::GetWindowText([Win]::GetForegroundWindow(), $sb, 512) | Out-Null; $sb.ToString()`).catch(() => undefined);
    return { platform: "win32", activeWindow, windows: [], availableBackends: { powershell: true, user32: true } };
  }

  async screenshot(path: string) {
    await mkdir(dirname(path), { recursive: true });
    await powershell(`Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $bounds=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $bounds.Width,$bounds.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($bounds.Location,[System.Drawing.Point]::Empty,$bounds.Size); $bmp.Save(${psString(path)}); $g.Dispose(); $bmp.Dispose()`);
    return `Screenshot saved: ${path}`;
  }

  async click(x: number, y: number) {
    await powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${x},${y}); Add-Type @"
using System.Runtime.InteropServices;
public class Mouse { [DllImport("user32.dll")] public static extern void mouse_event(int dwFlags, int dx, int dy, int cButtons, int dwExtraInfo); }
"@; [Mouse]::mouse_event(0x0002,0,0,0,0); [Mouse]::mouse_event(0x0004,0,0,0,0)`);
    return `Clicked at ${x},${y}`;
  }

  async typeText(text: string) {
    await powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psString(text)})`);
    return "Typed text";
  }

  async key(key: string) {
    await powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psString(`{${key}}`)})`);
    return `Pressed ${key}`;
  }
}

class UnsupportedDesktopAdapter implements DesktopAdapter {
  async getState(): Promise<DesktopState> {
    return { platform: process.platform, availableBackends: {} };
  }
  async screenshot(): Promise<string> {
    throw new Error(`Unsupported desktop platform: ${process.platform}`);
  }
  async click(): Promise<string> {
    throw new Error(`Unsupported desktop platform: ${process.platform}`);
  }
  async typeText(): Promise<string> {
    throw new Error(`Unsupported desktop platform: ${process.platform}`);
  }
  async key(): Promise<string> {
    throw new Error(`Unsupported desktop platform: ${process.platform}`);
  }
}

async function existsCommand(command: string) {
  return execa("sh", ["-lc", `command -v ${command}`], { reject: false }).then((result) => result.exitCode === 0).catch(() => false);
}

async function requireCommand(command: string, message: string) {
  if (!(await existsCommand(command))) throw new Error(message);
}

async function powershell(script: string) {
  const executable = process.platform === "win32" ? "powershell" : "pwsh";
  return execa(executable, ["-NoProfile", "-Command", script]).then((result) => result.stdout);
}

function psString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function macKeyCode(key: string) {
  const map: Record<string, number> = { Enter: 36, Return: 36, Escape: 53, Tab: 48, Space: 49, Backspace: 51, Delete: 51 };
  return map[key] ?? 36;
}
