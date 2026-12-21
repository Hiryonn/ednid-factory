// Ednid Factory — icônes et images de fond des logiciels/jeux
// L'icône est lue dans le .exe (256 px), sinon demandée au Shell Windows, sinon 32 px via Electron.
// L'image de fond est générée par l'interface à partir de cette icône, puis enregistrée ici.
const { app, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { spawn } = require('child_process');
const P = require('./plateforme');

const MEDIA_DIR = path.join(app.getPath('userData'), 'media');

// Script PowerShell : lit l'icône dans le .exe en grande taille, en conservant la transparence.
// Le Shell Windows ne sert que de secours : il garde les icônes en cache par chemin, et rendait
// donc l'ancienne icône après la mise à jour d'un logiciel.
const PS_SCRIPT = String.raw`
param([string]$Exe, [string]$Out, [int]$Size = 256)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class EdnidIcon {
  [StructLayout(LayoutKind.Sequential)]
  public struct SIZE { public int cx; public int cy; }

  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IShellItemImageFactory {
    [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  public static extern void SHCreateItemFromParsingName(
    string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
    [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, uint[] ids, uint count, uint flags);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);

  // Icône lue dans le fichier lui-même, sans le cache de Windows
  public static bool SaveFromExe(string file, string outPng, int size) {
    IntPtr[] h = new IntPtr[1];
    uint n = PrivateExtractIcons(file, 0, size, size, h, new uint[1], 1, 0);
    if (n == 0 || n == 0xFFFFFFFF || h[0] == IntPtr.Zero) return false;
    try {
      using (Icon i = Icon.FromHandle(h[0]))
      using (Bitmap b = i.ToBitmap()) b.Save(outPng, ImageFormat.Png);
      return true;
    } finally { DestroyIcon(h[0]); }
  }

  public static void Save(string file, string outPng, int size) {
    IShellItemImageFactory factory;
    SHCreateItemFromParsingName(file, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out factory);
    IntPtr hbm;
    // 0x4 = SIIGBF_ICONONLY (l'icône, pas une miniature)
    int hr = factory.GetImage(new SIZE { cx = size, cy = size }, 0x4, out hbm);
    if (hr != 0) throw new Exception("GetImage a échoué : " + hr);
    try {
      using (Bitmap src = Image.FromHbitmap(hbm)) {
        Rectangle r = new Rectangle(0, 0, src.Width, src.Height);
        BitmapData data = src.LockBits(r, ImageLockMode.ReadOnly, src.PixelFormat);
        try {
          using (Bitmap argb = new Bitmap(data.Width, data.Height, data.Stride, PixelFormat.Format32bppArgb, data.Scan0)) {
            argb.Save(outPng, ImageFormat.Png);
          }
        } finally { src.UnlockBits(data); }
      }
    } finally { DeleteObject(hbm); }
  }
}
"@
$ok = $false
try { $ok = [EdnidIcon]::SaveFromExe($Exe, $Out, $Size) } catch {}
if (-not $ok) { [EdnidIcon]::Save($Exe, $Out, $Size) }
`;

function safeName(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function runPowerShell(scriptPath, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
      { windowsHide: true }
    );
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || 'PowerShell a échoué'))));
  });
}

/** Image "vide" ou quasi transparente (icône par défaut ratée). */
function looksEmpty(img) {
  if (img.isEmpty()) return true;
  const { width, height } = img.getSize();
  const buf = img.toBitmap();
  let opaque = 0;
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 16) opaque++;
  return opaque < width * height * 0.02;
}

/** Extrait l'icône du .exe vers media/<id>-icon.png. Renvoie le chemin ou null. */
async function extractIcon(id, exePath) {
  if (!exePath || !fs.existsSync(exePath)) return null;
  await fsp.mkdir(MEDIA_DIR, { recursive: true });
  const out = path.join(MEDIA_DIR, safeName(id) + '-icon.png');

  if (process.platform === 'win32') {
    try {
      const script = path.join(MEDIA_DIR, 'extract-icon.ps1');
      // BOM UTF-8 pour que PowerShell 5 lise correctement le script
      await fsp.writeFile(script, '﻿' + PS_SCRIPT, 'utf8');
      await runPowerShell(script, ['-Exe', exePath, '-Out', out, '-Size', '256']);
      const img = nativeImage.createFromPath(out);
      if (!looksEmpty(img)) return out;
    } catch (e) {
      console.warn('Icône haute définition indisponible :', e.message);
    }
  }

  // Mac : le fichier .icns du logiciel, converti par « sips » (fourni avec macOS)
  const icns = process.platform === 'darwin' && P.isBundle(exePath) && P.bundleIcon(exePath);
  if (icns) {
    const done = await new Promise((resolve) => {
      const p = spawn('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '256', icns, '--out', out], { stdio: 'ignore' });
      p.on('error', () => resolve(false));
      p.on('close', (code) => resolve(code === 0));
    });
    if (done && !looksEmpty(nativeImage.createFromPath(out))) return out;
  }

  // Secours : icône système (32 px sous Windows ; « large » n'existe pas sur Mac)
  try {
    const img = await app.getFileIcon(exePath, { size: process.platform === 'darwin' ? 'normal' : 'large' });
    if (!img.isEmpty()) {
      await fsp.writeFile(out, img.toPNG());
      return out;
    }
  } catch {}
  return null;
}

async function saveDataUrl(id, kind, dataUrl) {
  await fsp.mkdir(MEDIA_DIR, { recursive: true });
  const out = path.join(MEDIA_DIR, `${safeName(id)}-${kind}.png`);
  const base64 = String(dataUrl).split(',')[1] || '';
  await fsp.writeFile(out, Buffer.from(base64, 'base64'));
  return out;
}

async function copyImage(id, kind, srcPath) {
  await fsp.mkdir(MEDIA_DIR, { recursive: true });
  const ext = path.extname(srcPath).toLowerCase() || '.png';
  const out = path.join(MEDIA_DIR, `${safeName(id)}-${kind}${ext}`);
  await fsp.copyFile(srcPath, out);
  return out;
}

/** data: URL d'un fichier image (évite les soucis de canvas "tainted" avec file://). */
async function toDataUrl(file) {
  if (!file || !fs.existsSync(file)) return null;
  const ext = path.extname(file).toLowerCase().slice(1);
  const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext] || 'image/png';
  return `data:${mime};base64,` + (await fsp.readFile(file)).toString('base64');
}

async function removeMedia(id) {
  try {
    const prefix = safeName(id) + '-';
    for (const f of await fsp.readdir(MEDIA_DIR)) {
      if (f.startsWith(prefix)) await fsp.rm(path.join(MEDIA_DIR, f), { force: true });
    }
  } catch {}
}

module.exports = { extractIcon, saveDataUrl, copyImage, toDataUrl, removeMedia, MEDIA_DIR };
