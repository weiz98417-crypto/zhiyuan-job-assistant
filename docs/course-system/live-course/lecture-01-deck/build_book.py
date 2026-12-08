import base64
import html
import json
import mimetypes
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent
SLIDES_DIR = ROOT / "slides"
ASSETS_DIR = ROOT / "assets"
OUT_FILE = ROOT / "index.html"


def inline_assets(markup: str) -> str:
    def repl(match: re.Match) -> str:
        rel = match.group(1)
        asset_path = (SLIDES_DIR / rel).resolve()
        if not asset_path.exists():
            return match.group(0)
        mime, _ = mimetypes.guess_type(str(asset_path))
        mime = mime or "image/png"
        b64 = base64.b64encode(asset_path.read_bytes()).decode("ascii")
        return f'src="data:{mime};base64,{b64}"'

    return re.sub(r'src="(\.\./assets/[^"]+)"', repl, markup)


def extract_slide(path: pathlib.Path) -> dict:
    raw = path.read_text(encoding="utf-8")
    title_m = re.search(r"<title>(.*?)</title>", raw, re.S)
    title = html.unescape(title_m.group(1).strip()) if title_m else path.stem

    style_m = re.search(r"<style>(.*?)</style>", raw, re.S)
    css = style_m.group(1).strip() if style_m else ""

    script_m = re.search(r"<script>(.*?)</script>", raw, re.S)
    js = script_m.group(1).strip() if script_m else ""

    body_m = re.search(r"<body>(.*?)</body>", raw, re.S)
    body = body_m.group(1) if body_m else ""
    body = re.sub(r"<script>.*?</script>", "", body, flags=re.S).strip()
    body = inline_assets(body)

    # Extract just the inner .spread or .spread-wide markup so the book shell owns the desk frame
    spread_m = re.search(r'(<div class="spread(?:-wide)?\b.*)', body, re.S)
    if spread_m:
        inner = spread_m.group(1)
        # strip trailing </section>
        inner = re.sub(r"</section>\s*$", "", inner, flags=re.S).strip()
    else:
        inner = body

    return {"id": path.stem, "title": title, "css": css, "html": inner, "js": js}


def build() -> None:
    theme_css = (SLIDES_DIR / "book-theme.css").read_text(encoding="utf-8")
    slide_files = sorted(SLIDES_DIR.glob("slide-*.html"))
    slides = [extract_slide(p) for p in slide_files]

    all_slide_css = "\n\n".join(
        f"/* === {s['id']} === */\n{s['css']}" for s in slides if s["css"]
    )

    slides_dom = []
    for idx, s in enumerate(slides):
        active_cls = " is-active" if idx == 0 else ""
        slides_dom.append(
            f'<div class="book-spread-slot{active_cls}" data-idx="{idx}" data-title="{html.escape(s["title"])}">\n'
            f'{s["html"]}\n'
            f"</div>"
        )

    slides_meta = json.dumps(
        [{"idx": i, "id": s["id"], "title": s["title"]} for i, s in enumerate(slides)],
        ensure_ascii=False,
    )

    slide_scripts = "\n".join(
        f"// === {s['id']} ===\n(function(){{\n{s['js']}\n}})();"
        for s in slides
        if s["js"]
    )

    output = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>纸鸢 AI 求职助手 · 第一讲（3D 精装对开版）</title>
<style>
{theme_css}

/* === 覆盖单页静态体设置，启用自适应 3D 翻书舞台 === */
html, body {{
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: radial-gradient(circle at 50% 42%, #ECE6DA, #D5CCBC);
  user-select: none;
}}

.viewport {{
  position: fixed;
  inset: 0;
  overflow: hidden;
}}

.stage-scaler {{
  position: absolute;
  left: 50%;
  top: 50%;
  width: 1920px;
  height: 1080px;
  transform-origin: center center;
  display: flex;
  align-items: center;
  justify-content: center;
  will-change: transform;
}}

/* 书壳外框（1820×1008 对开本体，居中于 1920×1080） */
.book-shell {{
  position: relative;
  width: 1820px;
  height: 1008px;
  perspective: 3200px;
  transform-style: preserve-3d;
  border-radius: 2px;
}}

/* 书口微厚纸页叠层质感 */
.book-shell::before {{
  content: "";
  position: absolute;
  inset: 6px -8px -6px -8px;
  background: linear-gradient(
    to right,
    #DED7C8 0px, #F4EFE5 4px, #D9D1C0 8px,
    transparent 8px, transparent calc(100% - 8px),
    #D9D1C0 calc(100% - 8px), #F4EFE5 calc(100% - 4px), #DED7C8 100%
  );
  box-shadow: 0 32px 76px rgba(30, 27, 23, 0.26), 0 6px 18px rgba(30, 27, 23, 0.14);
  pointer-events: none;
  z-index: 0;
}}

.book-spread-slot {{
  position: absolute;
  inset: 0;
  width: 1820px;
  height: 1008px;
  display: none;
  z-index: 2;
}}

.book-spread-slot.is-active {{
  display: block;
}}

/* 3D 翻页动画层：精准以 910px 书脊为轴 */
.flip-overlay {{
  position: absolute;
  inset: 0;
  width: 1820px;
  height: 1008px;
  z-index: 40;
  pointer-events: none;
  display: none;
  perspective: 3200px;
  transform-style: preserve-3d;
}}

.flip-overlay.is-running {{
  display: block;
}}

.flip-half-base {{
  position: absolute;
  top: 0;
  width: 910px;
  height: 1008px;
  overflow: hidden;
  background: var(--page);
}}

.flip-half-base.left {{ left: 0; }}
.flip-half-base.right {{ left: 910px; }}

.flip-half-base.left .half-inner {{
  width: 1820px;
  height: 1008px;
  transform: translateX(0);
}}

.flip-half-base.right .half-inner {{
  width: 1820px;
  height: 1008px;
  transform: translateX(-910px);
}}

/* 真正绕书脊旋转的 3D 书页 */
.flip-leaf {{
  position: absolute;
  top: 0;
  left: 910px;
  width: 910px;
  height: 1008px;
  transform-origin: left center;
  transform-style: preserve-3d;
  will-change: transform;
}}

.leaf-face {{
  position: absolute;
  inset: 0;
  width: 910px;
  height: 1008px;
  overflow: hidden;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  background: var(--page);
}}

.leaf-face.front .half-inner {{
  width: 1820px;
  height: 1008px;
  transform: translateX(-910px);
}}

.leaf-face.back {{
  transform: rotateY(180deg);
}}

.leaf-face.back .half-inner {{
  width: 1820px;
  height: 1008px;
  transform: translateX(0);
}}

/* 翻页纸面动态折光与阴影 */
.leaf-shade {{
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 30;
}}

.leaf-face.front .leaf-shade {{
  background: linear-gradient(to right, rgba(30,27,23,0.16) 0%, rgba(255,255,255,0.14) 22%, rgba(30,27,23,0.06) 100%);
  opacity: 0;
  transition: opacity 0.3s ease;
}}

.leaf-face.back .leaf-shade {{
  background: linear-gradient(to left, rgba(30,27,23,0.16) 0%, rgba(255,255,255,0.14) 22%, rgba(30,27,23,0.05) 100%);
  opacity: 0;
  transition: opacity 0.3s ease;
}}

.flip-leaf.turning .leaf-shade {{
  opacity: 1;
}}

.under-shadow {{
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 25;
  opacity: 0;
  transition: opacity 0.32s ease;
}}

.flip-half-base.left .under-shadow {{
  background: linear-gradient(to left, rgba(30,27,23,0.28), transparent 45%);
}}

.flip-half-base.right .under-shadow {{
  background: linear-gradient(to right, rgba(30,27,23,0.28), transparent 45%);
}}

/* 书页左右最外缘热区（轻点翻页，绝不干扰正文交互） */
.edge-zone {{
  position: absolute;
  top: 0;
  bottom: 0;
  width: 44px;
  z-index: 35;
  cursor: pointer;
  background: transparent;
  border: none;
}}
.edge-zone.prev {{ left: 0; }}
.edge-zone.next {{ right: 0; }}

/* 概览目录墙（按 G 呼出） */
.overview-modal {{
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(24, 21, 18, 0.94);
  display: none;
  flex-direction: column;
  padding: 28px 40px 36px;
  overflow-y: auto;
}}

.overview-modal.open {{
  display: flex;
}}

.ov-top {{
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 24px;
  color: #FCF9F2;
}}

.ov-title {{
  font-family: var(--serif);
  font-size: 26px;
  font-weight: 700;
}}

.ov-close {{
  border: 1px solid rgba(252, 249, 242, 0.3);
  background: transparent;
  color: #FCF9F2;
  font-size: 15px;
  padding: 8px 18px;
  border-radius: 999px;
  cursor: pointer;
}}

.ov-grid {{
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20px;
}}

.ov-card {{
  background: #25211D;
  border: 2px solid transparent;
  border-radius: 8px;
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.16s ease, border-color 0.16s ease;
}}

.ov-card:hover, .ov-card.current {{
  border-color: #E05641;
  transform: translateY(-2px);
}}

.ov-thumb {{
  position: relative;
  width: 100%;
  aspect-ratio: 1820 / 1008;
  overflow: hidden;
  background: var(--page);
}}

.ov-thumb-inner {{
  position: absolute;
  top: 0;
  left: 0;
  width: 1820px;
  height: 1008px;
  transform-origin: top left;
  pointer-events: none;
}}

.ov-meta {{
  padding: 10px 14px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  color: #EFEAE0;
  font-size: 14px;
}}

.ov-num {{
  font-family: var(--mono);
  color: #F3A395;
  font-weight: 700;
  flex-shrink: 0;
}}

.ov-name {{
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}

/* 右上角隐形目录书签按钮（默认静默，悬停亮起，零干扰） */
.toc-fab {{
  position: fixed;
  top: 16px;
  right: 20px;
  z-index: 120;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid rgba(30, 27, 23, 0.16);
  background: rgba(252, 249, 242, 0.86);
  backdrop-filter: blur(8px);
  color: var(--ink);
  font-family: var(--serif);
  font-size: 14px;
  font-weight: 700;
  padding: 7px 14px;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(30, 27, 23, 0.10);
  opacity: 0.28;
  transition: opacity 0.2s ease, border-color 0.2s ease, background 0.2s ease, transform 0.2s ease;
}}

.toc-fab:hover,
.toc-fab:focus-visible,
.toc-fab.is-open {{
  opacity: 1;
  border-color: var(--cinnabar);
  background: #FCF9F2;
  color: var(--cinnabar);
  transform: translateY(-1px);
}}

/* 侧滑式线装目录抽屉 */
.toc-backdrop {{
  position: fixed;
  inset: 0;
  z-index: 170;
  background: rgba(24, 21, 18, 0.36);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.24s ease;
}}

.toc-backdrop.open {{
  opacity: 1;
  pointer-events: auto;
}}

.toc-drawer {{
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: 420px;
  max-width: 90vw;
  z-index: 180;
  background: #FCF9F2;
  border-left: 1px solid var(--hair);
  box-shadow: -16px 0 48px rgba(24, 21, 18, 0.22);
  transform: translateX(100%);
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
  display: flex;
  flex-direction: column;
}}

.toc-drawer.open {{
  transform: translateX(0);
}}

.toc-head {{
  padding: 22px 24px 16px;
  border-bottom: 2px solid var(--hair-strong);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  background: var(--page-right);
}}

.toc-title {{
  font-family: var(--serif);
  font-size: 22px;
  font-weight: 700;
  color: var(--ink);
}}

.toc-actions {{
  display: flex;
  align-items: center;
  gap: 8px;
}}

.toc-action-btn {{
  border: 1px solid var(--hair);
  background: #FFFFFF;
  color: var(--ink);
  font-family: var(--sans);
  font-size: 13px;
  font-weight: 600;
  padding: 5px 11px;
  border-radius: 999px;
  cursor: pointer;
}}

.toc-action-btn:hover {{
  border-color: var(--cinnabar);
  color: var(--cinnabar);
}}

.toc-body {{
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px 28px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}}

.toc-group-label {{
  font-family: var(--serif);
  font-size: 14px;
  font-weight: 700;
  color: var(--cinnabar);
  padding: 0 8px 6px;
  border-bottom: 1px solid var(--hair);
  margin-bottom: 6px;
}}

.toc-list {{
  display: flex;
  flex-direction: column;
  gap: 4px;
}}

.toc-item {{
  display: grid;
  grid-template-columns: 34px 1fr;
  align-items: baseline;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 4px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}}

.toc-item:hover {{
  background: rgba(30, 27, 23, 0.05);
}}

.toc-item.current {{
  background: var(--cinnabar-soft);
  box-shadow: inset 3px 0 0 var(--cinnabar);
}}

.toc-num {{
  font-family: var(--mono);
  font-size: 13px;
  font-weight: 700;
  color: var(--ink-muted);
}}

.toc-item.current .toc-num {{
  color: var(--cinnabar);
}}

.toc-name {{
  font-family: var(--sans);
  font-size: 15px;
  line-height: 1.4;
  color: var(--ink);
  font-weight: 500;
}}

.toc-item.current .toc-name {{
  font-weight: 700;
  color: var(--cinnabar);
}}

/* === 各页独立样式 === */
{all_slide_css}
</style>
</head>
<body>
  <div class="viewport" id="viewport">
    <div class="stage-scaler" id="scaler">
      <div class="book-shell" id="bookShell">
        {"".join(slides_dom)}

        <div class="flip-overlay" id="flipOverlay" aria-hidden="true">
          <div class="flip-half-base left">
            <div class="half-inner" id="baseLeft"></div>
            <div class="under-shadow" id="shadowLeft"></div>
          </div>
          <div class="flip-half-base right">
            <div class="half-inner" id="baseRight"></div>
            <div class="under-shadow" id="shadowRight"></div>
          </div>
          <div class="flip-leaf" id="flipLeaf">
            <div class="leaf-face front">
              <div class="half-inner" id="leafFront"></div>
              <div class="leaf-shade"></div>
            </div>
            <div class="leaf-face back">
              <div class="half-inner" id="leafBack"></div>
              <div class="leaf-shade"></div>
            </div>
          </div>
        </div>

        <button class="edge-zone prev" id="edgePrev" aria-label="上一页"></button>
        <button class="edge-zone next" id="edgeNext" aria-label="下一页"></button>
      </div>
    </div>
  </div>

  <button class="toc-fab" id="tocFab" aria-label="展开课程目录" title="目录 (M)">
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.5 4h11M2.5 8h11M2.5 12h7.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
    </svg>
    <span>目录</span>
    <span id="counter" style="font-family:var(--mono);font-size:12px;opacity:0.75;">1/{len(slides)}</span>
  </button>

  <div class="toc-backdrop" id="tocBackdrop"></div>
  <aside class="toc-drawer" id="tocDrawer" role="dialog" aria-label="第一讲章节目录">
    <div class="toc-head">
      <div class="toc-title">第一讲 · 目录</div>
      <div class="toc-actions">
        <button class="toc-action-btn" id="tocToGrid" title="全页缩略图 (G)">缩略图</button>
        <button class="toc-action-btn" id="tocClose">关闭</button>
      </div>
    </div>
    <div class="toc-body" id="tocBody"></div>
  </aside>

  <div class="overview-modal" id="ovModal" role="dialog" aria-label="全部页面目录">
    <div class="ov-top">
      <div class="ov-title">第一讲 · 全部对开页</div>
      <button class="ov-close" id="ovClose">关闭</button>
    </div>
    <div class="ov-grid" id="ovGrid"></div>
  </div>

<script>
const SLIDES_META = {slides_meta};
const STORAGE_KEY = "zhiyuan-l1-book-page";
const slots = Array.from(document.querySelectorAll(".book-spread-slot"));
const scaler = document.getElementById("scaler");
const counter = document.getElementById("counter");
const flipOverlay = document.getElementById("flipOverlay");
const flipLeaf = document.getElementById("flipLeaf");
const baseLeft = document.getElementById("baseLeft");
const baseRight = document.getElementById("baseRight");
const leafFront = document.getElementById("leafFront");
const leafBack = document.getElementById("leafBack");
const shadowLeft = document.getElementById("shadowLeft");
const shadowRight = document.getElementById("shadowRight");
const ovModal = document.getElementById("ovModal");
const ovGrid = document.getElementById("ovGrid");
const tocFab = document.getElementById("tocFab");
const tocBackdrop = document.getElementById("tocBackdrop");
const tocDrawer = document.getElementById("tocDrawer");
const tocBody = document.getElementById("tocBody");

let current = 0;
let isFlipping = false;
let flipEnabled = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function fitStage() {{
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  const s = Math.min(vw / 1920, vh / 1080);
  scaler.style.transform = "translate(-50%, -50%) scale(" + s + ")";
}}
window.addEventListener("resize", fitStage);
window.addEventListener("load", fitStage);
fitStage();

function cloneSpreadMarkup(idx) {{
  const clone = slots[idx].firstElementChild.cloneNode(true);
  clone.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
  return clone;
}}

function setActiveInstant(idx) {{
  slots.forEach((s, i) => s.classList.toggle("is-active", i === idx));
  current = idx;
  counter.textContent = (current + 1) + "/" + slots.length;
  try {{ localStorage.setItem(STORAGE_KEY, String(current)); }} catch (_) {{}}
  updateOverviewHighlight();
  updateTocHighlight();
}}

function goTo(targetIdx, animate = true) {{
  if (targetIdx < 0 || targetIdx >= slots.length || targetIdx === current || isFlipping) return;
  if (!animate || !flipEnabled) {{
    setActiveInstant(targetIdx);
    return;
  }}

  const forward = targetIdx > current;
  isFlipping = true;

  baseLeft.innerHTML = "";
  baseRight.innerHTML = "";
  leafFront.innerHTML = "";
  leafBack.innerHTML = "";

  if (forward) {{
    baseLeft.appendChild(cloneSpreadMarkup(current));
    baseRight.appendChild(cloneSpreadMarkup(targetIdx));
    leafFront.appendChild(cloneSpreadMarkup(current));
    leafBack.appendChild(cloneSpreadMarkup(targetIdx));
  }} else {{
    baseLeft.appendChild(cloneSpreadMarkup(targetIdx));
    baseRight.appendChild(cloneSpreadMarkup(current));
    leafFront.appendChild(cloneSpreadMarkup(targetIdx));
    leafBack.appendChild(cloneSpreadMarkup(current));
  }}

  flipLeaf.style.transition = "none";
  flipLeaf.style.transform = forward ? "rotateY(0deg)" : "rotateY(-180deg)";
  shadowLeft.style.opacity = "0";
  shadowRight.style.opacity = "0";
  flipOverlay.classList.add("is-running");

  // 强制重排以启动 3D 翻页过渡
  void flipLeaf.offsetWidth;

  flipLeaf.classList.add("turning");
  flipLeaf.style.transition = "transform 640ms cubic-bezier(0.42, 0, 0.22, 1)";
  flipLeaf.style.transform = forward ? "rotateY(-180deg)" : "rotateY(0deg)";
  if (forward) {{
    shadowLeft.style.opacity = "1";
    shadowRight.style.opacity = "0.7";
  }} else {{
    shadowRight.style.opacity = "1";
    shadowLeft.style.opacity = "0.7";
  }}

  const finish = () => {{
    flipLeaf.classList.remove("turning");
    flipOverlay.classList.remove("is-running");
    setActiveInstant(targetIdx);
    isFlipping = false;
  }};
  setTimeout(finish, 660);
}}

// 目录墙
let ovBuilt = false;
function buildOverview() {{
  if (ovBuilt) return;
  ovBuilt = true;
  SLIDES_META.forEach(meta => {{
    const card = document.createElement("div");
    card.className = "ov-card";
    card.dataset.idx = meta.idx;
    const thumb = document.createElement("div");
    thumb.className = "ov-thumb";
    const inner = document.createElement("div");
    inner.className = "ov-thumb-inner";
    inner.appendChild(cloneSpreadMarkup(meta.idx));
    thumb.appendChild(inner);
    const label = document.createElement("div");
    label.className = "ov-meta";
    label.innerHTML = '<span class="ov-num">' + String(meta.idx + 1).padStart(2, "0") + '</span><span class="ov-name">' + meta.title + '</span>';
    card.appendChild(thumb);
    card.appendChild(label);
    card.addEventListener("click", () => {{
      ovModal.classList.remove("open");
      goTo(meta.idx, false);
    }});
    ovGrid.appendChild(card);
  }});
  resizeOverviewThumbs();
}}

function resizeOverviewThumbs() {{
  ovGrid.querySelectorAll(".ov-thumb").forEach(box => {{
    const scale = box.clientWidth / 1820;
    const inner = box.firstElementChild;
    if (inner && scale > 0) inner.style.transform = "scale(" + scale + ")";
  }});
}}
window.addEventListener("resize", () => {{
  if (ovModal.classList.contains("open")) resizeOverviewThumbs();
}});

function updateOverviewHighlight() {{
  ovGrid.querySelectorAll(".ov-card").forEach(c => {{
    c.classList.toggle("current", Number(c.dataset.idx) === current);
  }});
}}

function toggleOverview() {{
  const willOpen = !ovModal.classList.contains("open");
  if (willOpen) {{
    closeToc();
    buildOverview();
    ovModal.classList.add("open");
    requestAnimationFrame(() => {{
      resizeOverviewThumbs();
      updateOverviewHighlight();
    }});
  }} else {{
    ovModal.classList.remove("open");
  }}
}}

// 章节化侧滑目录
const TOC_GROUPS = [
  {{ label: "卷首 · 开篇与定位", range: [0, 3] }},
  {{ label: "上卷 · 全景、架构与工作区", range: [4, 10] }},
  {{ label: "中卷 · 产品壁垒与横向对标", range: [11, 13] }},
  {{ label: "下卷 · 底层悬念与第二讲预告", range: [14, 99] }}
];
let tocBuilt = false;
function buildToc() {{
  if (tocBuilt) return;
  tocBuilt = true;
  TOC_GROUPS.forEach(group => {{
    const items = SLIDES_META.filter(m => m.idx >= group.range[0] && m.idx <= group.range[1]);
    if (!items.length) return;
    const sec = document.createElement("section");
    const lbl = document.createElement("div");
    lbl.className = "toc-group-label";
    lbl.textContent = group.label;
    sec.appendChild(lbl);
    const list = document.createElement("div");
    list.className = "toc-list";
    items.forEach(meta => {{
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toc-item";
      btn.dataset.idx = meta.idx;
      btn.innerHTML = '<span class="toc-num">' + String(meta.idx + 1).padStart(2, "0") + '</span><span class="toc-name">' + meta.title + '</span>';
      btn.addEventListener("click", () => {{
        closeToc();
        goTo(meta.idx, true);
      }});
      list.appendChild(btn);
    }});
    sec.appendChild(list);
    tocBody.appendChild(sec);
  }});
  updateTocHighlight();
}}

function updateTocHighlight() {{
  tocBody.querySelectorAll(".toc-item").forEach(item => {{
    item.classList.toggle("current", Number(item.dataset.idx) === current);
  }});
}}

function openToc() {{
  ovModal.classList.remove("open");
  buildToc();
  tocDrawer.classList.add("open");
  tocBackdrop.classList.add("open");
  tocFab.classList.add("is-open");
  updateTocHighlight();
  const activeItem = tocBody.querySelector(".toc-item.current");
  if (activeItem) activeItem.scrollIntoView({{ block: "nearest" }});
}}

function closeToc() {{
  tocDrawer.classList.remove("open");
  tocBackdrop.classList.remove("open");
  tocFab.classList.remove("is-open");
}}

function toggleToc() {{
  if (tocDrawer.classList.contains("open")) closeToc();
  else openToc();
}}

document.getElementById("edgePrev").addEventListener("click", () => goTo(current - 1));
document.getElementById("edgeNext").addEventListener("click", () => goTo(current + 1));
document.getElementById("ovClose").addEventListener("click", () => ovModal.classList.remove("open"));
tocFab.addEventListener("click", toggleToc);
tocBackdrop.addEventListener("click", closeToc);
document.getElementById("tocClose").addEventListener("click", closeToc);
document.getElementById("tocToGrid").addEventListener("click", toggleOverview);

window.addEventListener("keydown", e => {{
  if (e.key === "Escape") {{
    if (tocDrawer.classList.contains("open")) {{ closeToc(); return; }}
    if (ovModal.classList.contains("open")) {{ ovModal.classList.remove("open"); return; }}
  }}
  if (e.key === "m" || e.key === "M") {{ toggleToc(); return; }}
  if (e.key === "g" || e.key === "G") {{ toggleOverview(); return; }}
  if (e.key === "f" || e.key === "F") {{
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
    return;
  }}
  if (ovModal.classList.contains("open") || tocDrawer.classList.contains("open")) return;
  if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {{
    e.preventDefault();
    goTo(current + 1);
  }} else if (e.key === "ArrowLeft" || e.key === "PageUp") {{
    e.preventDefault();
    goTo(current - 1);
  }} else if (e.key === "Home") {{
    goTo(0, false);
  }} else if (e.key === "End") {{
    goTo(slots.length - 1, false);
  }}
}});

// 恢复上次播放页码（支持 #page=N 覆盖）
let startPage = 0;
const hashMatch = location.hash.match(/page=(\d+)/);
if (hashMatch) {{
  startPage = Math.max(0, Math.min(slots.length - 1, Number(hashMatch[1]) - 1));
}} else {{
  try {{
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    if (!Number.isNaN(saved) && saved >= 0 && saved < slots.length) startPage = saved;
  }} catch (_) {{}}
}}
setActiveInstant(startPage);

// 各页内部交互脚本
{slide_scripts}
</script>
</body>
</html>
"""
    OUT_FILE.write_text(output, encoding="utf-8")
    print(f"Built {OUT_FILE} ({len(slides)} spreads, {OUT_FILE.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    build()
