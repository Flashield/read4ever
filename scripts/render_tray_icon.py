#!/usr/bin/env python3
"""把 src-tauri/icons/tray-icon.svg 渲染成 36×36 的托盘模板图 tray-icon.png（黑色+alpha）。

macOS 菜单栏托盘按 18pt 显示，36px 恰为 @2x；模板行为由 lib.rs 里 icon_as_template(true) 开启，
系统按菜单栏深浅自动渲染白/黑，PNG 本身保持黑色+alpha 即可。
渲染器用 playwright 的 Chromium（仓库验收脚本同款依赖），整幅矢量直出 36px，无重采样。

用法（read4ever/ 下）：uv run --with playwright -- python3 -I scripts/render_tray_icon.py
"""
import io
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parent.parent
SVG = REPO / "src-tauri/icons/tray-icon.svg"
OUT = REPO / "src-tauri/icons/tray-icon.png"

svg = SVG.read_text(encoding="utf-8")
with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 36, "height": 36}, device_scale_factor=1)
    page.set_content(f'<html><body style="margin:0;background:transparent">{svg}</body></html>')
    png = page.screenshot(omit_background=True)
    browser.close()
OUT.write_bytes(png)
print(f"已写出 {OUT}（{len(png)} 字节）")
