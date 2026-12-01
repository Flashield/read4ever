#!/usr/bin/env python3
"""应用图标资产回归（2026-12-01 SVG 重绘票）。

背景：图标唯一源头是 src-tauri/icons/icon.svg（霓虹版），全套产物由
    npx tauri icon src-tauri/icons/icon.svg --ios-color "#000"
重生成（直接覆盖桌面 icns/ico/png、gen/apple 的 AppIcon、android mipmap）。历史事故：
票 20 前改过图标源却没重生成，iOS appiconset 一直装着 Tauri 默认 logo。另两条 iOS 硬规则：
主屏图标必须不透明（透明被系统压黑，故按黑底设计、--ios-color 压平）；四边要留安全区
（iPhone 圆角会切；画布 1024、书本占 75%）。

本脚本验证：
  1) 源头 icon.svg 存在且 viewBox 为正方形（tauri icon 拒绝非正方源）
  2) tauri.conf.json bundle.icon 列出的文件都在
  3) iOS appiconset 每张：尺寸符合 Contents.json、四角纯黑（压平底色 #000）、无透明像素
     （tauri icon 压平后边缘会残留 alpha=254 的取整值，故下限取 250）
  4) iPhone 圆角安全区：iOS 1024 蒙 22.37% 圆角后，切割区不得有非黑像素
  5) 桌面 icon.png / 128x128 / 32x32 四角透明（macOS 不切圆角，透明须保留）
  6) 全量同步（最慢，放最后）：在临时目录用 tauri icon 完整生成一遍，仓库里的每个产物都必须
     与之相同——PNG 逐像素、icns 按内部块排序比内容（工具每次写出的块顺序不同但内容确定）、
     其余比字节。抓「改了 SVG 没重生成」或「只重生成了一部分平台」，任何改动都抓得住
  7) 托盘模板图 tray-icon.png：36×36（菜单栏 18pt 的 @2x）、纯单色（模板只用 alpha，
     所有像素 R==G==B）、四角透明、有实心像素（书体在）。注意托盘 PNG 不经 tauri icon 生成，
     不参与第 6 项——改了 tray-icon.svg 后要用 scripts/render_tray_icon.py 重渲染

用法（read4ever/ 下；需要 node_modules 里的 tauri cli）：
  uv run --with pillow -- python3 -I scripts/verify/verify_icon.py
全部 PASS 退出码 0。"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

REPO = Path(__file__).resolve().parent.parent.parent
ICONS = REPO / "src-tauri" / "icons"
ICON_SVG = ICONS / "icon.svg"
APPICONSET = REPO / "src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset"
results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def ios_mask(size):
    """iOS 图标圆角蒙版（角半径 22.37%）。iOS 实际是超椭圆，比圆角矩形更饱满，这里偏保守。"""
    ss = 4
    big = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(big).rounded_rectangle(
        [0, 0, size * ss - 1, size * ss - 1], radius=round(size * ss * 0.2237), fill=255)
    return big.resize((size, size), Image.LANCZOS)


def icns_chunks(path):
    """icns 的内部块 (类型, 内容)，排好序。"""
    data = Path(path).read_bytes()
    out, i = [], 8
    while i < len(data):
        n = int.from_bytes(data[i + 4:i + 8], "big")
        out.append((data[i:i + 4], data[i + 8:i + n]))
        i += n
    return sorted(out)


def same_pixels(a, b):
    return Image.open(a).convert("RGBA").tobytes() == Image.open(b).convert("RGBA").tobytes()


def stale_files():
    """临时目录完整生成一遍，逐文件比对仓库产物。返回不一致列表。"""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "icons"
        r = subprocess.run(["npx", "tauri", "icon", str(ICON_SVG), "--ios-color", "#000", "-o", str(out)],
                           cwd=REPO, capture_output=True, text=True)
        if r.returncode != 0 or not out.exists():
            return [f"tauri icon 失败：{(r.stdout + r.stderr).strip()[-300:]}"], 0
        bad, total = [], 0
        for f in sorted(p for p in out.rglob("*") if p.is_file()):
            rel = f.relative_to(out)
            # 指定输出目录时工具把 iOS 的 18 张写进 <输出目录>/ios/；缺省输出则直写 gen/apple 的资源目录
            target = (APPICONSET / f.name) if rel.parts[0] == "ios" else (ICONS / rel)
            total += 1
            if not target.exists():
                bad.append(f"{target.relative_to(REPO)} 缺失")
            elif f.suffix == ".png" and not same_pixels(f, target):
                bad.append(f"{target.relative_to(REPO)} 像素不同")
            elif f.suffix == ".icns" and icns_chunks(f) != icns_chunks(target):
                bad.append(f"{target.relative_to(REPO)} 内容不同")
            elif f.suffix not in (".png", ".icns") and f.read_bytes() != target.read_bytes():
                bad.append(f"{target.relative_to(REPO)} 字节不同")
        return bad, total


def main():
    # 1 源头
    ok, detail = ICON_SVG.exists(), "文件不存在"
    if ok:
        root = re.search(r"<svg\b[^>]*>", ICON_SVG.read_text(encoding="utf-8")[:4000])
        vb = re.search(r'viewBox="([^"]*)"', root.group(0)) if root else None
        nums = [float(x) for x in re.findall(r"-?[\d.]+", vb.group(1))] if vb else []
        ok, detail = len(nums) == 4 and nums[2] > 0 and abs(nums[2] - nums[3]) < 1e-6, f"viewBox={nums}"
    check("1 源头 icon.svg 存在且 viewBox 为正方形", ok, detail)

    # 2 配置引用
    conf = json.loads((REPO / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    listed = conf.get("bundle", {}).get("icon", [])
    missing = [p for p in listed if not (REPO / "src-tauri" / p).exists()]
    check(f"2 tauri.conf.json bundle.icon {len(listed)} 项文件齐全", listed and not missing, missing)

    # 3 iOS appiconset
    entries = json.loads((APPICONSET / "Contents.json").read_text())["images"]
    bad = []
    for e in entries:
        w, h = (float(x) for x in e["size"].split("x"))
        s = float(e["scale"].rstrip("x"))
        p = APPICONSET / e["filename"]
        if not p.exists():
            bad.append(f"{e['filename']} 缺失")
            continue
        im = Image.open(p).convert("RGBA")
        if im.size != (int(w * s), int(h * s)):
            bad.append(f"{e['filename']} 尺寸 {im.size}")
        corners = [im.getpixel(xy) for xy in ((0, 0), (im.width - 1, 0), (0, im.height - 1), (im.width - 1, im.height - 1))]
        if any(c != (0, 0, 0, 255) for c in corners):
            bad.append(f"{e['filename']} 角非纯黑 {corners[0]}")
        lo = next((i for i, n in enumerate(im.getchannel("A").histogram()) if n), 256)
        if lo < 250:
            bad.append(f"{e['filename']} 含透明像素（最低 alpha {lo}）")
    check(f"3 iOS appiconset {len(entries)} 张：尺寸 / 纯黑角 / 不透明", entries and not bad, bad)

    # 4 圆角安全区
    big = Image.open(APPICONSET / "AppIcon-512@2x.png").convert("RGBA")
    inside = ios_mask(big.width).point(lambda v: 255 if v == 255 else 0)
    residue = Image.composite(big.convert("L"), Image.new("L", big.size, 0), Image.eval(inside, lambda v: 255 - v))
    check("4 iPhone 圆角切割区无非黑像素（内容都在安全区内）", residue.getbbox() is None, f"残留 bbox {residue.getbbox()}")

    # 5 桌面透明
    bad = []
    for name, size in (("icon.png", 512), ("128x128.png", 128), ("32x32.png", 32)):
        im = Image.open(ICONS / name).convert("RGBA")
        if im.size != (size, size) or im.getpixel((0, 0))[3] != 0:
            bad.append(f"{name} {im.size} 角 alpha={im.getpixel((0, 0))[3]}")
    check("5 桌面图标尺寸正确、四角透明", not bad, bad)

    # 6 全量同步
    bad, total = stale_files()
    shown = bad if len(bad) <= 6 else bad[:6] + [f"…共 {len(bad)} 项"]
    check(f"6 全量同步：仓库 {total} 个产物 = icon.svg 现生成结果", not bad, shown)

    # 7 托盘模板图
    bad = []
    tray = ICONS / "tray-icon.png"
    if not tray.exists():
        bad.append("tray-icon.png 缺失")
    else:
        im = Image.open(tray).convert("RGBA")
        if im.size != (36, 36):
            bad.append(f"尺寸 {im.size}，应 36×36（菜单栏 18pt 的 @2x）")
        raw = im.tobytes()
        if not all(raw[i] == raw[i + 1] == raw[i + 2] for i in range(0, len(raw), 4)):
            bad.append("含彩色像素（模板图必须单色，系统只取 alpha）")
        corners = [im.getpixel(xy)[3] for xy in ((0, 0), (35, 0), (0, 35), (35, 35))]
        if any(a != 0 for a in corners):
            bad.append(f"四角不透明 {corners}")
        if not any(raw[i + 3] == 255 for i in range(0, len(raw), 4)):
            bad.append("无实心像素（书体丢了？）")
    check("7 托盘模板图 tray-icon.png：36×36 / 单色 / 四角透明 / 有实心", not bad, bad)

    passed = sum(results)
    print(f"\n{passed}/{len(results)} PASS")
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
