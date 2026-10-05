from __future__ import annotations

import base64
from pathlib import Path
from fastapi import APIRouter, Response
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

router = APIRouter(tags=["documentation"])

# Resolve static asset paths
_BASE_DIR = Path(__file__).resolve().parents[3]
_LOGO_FILE = _BASE_DIR / "frontend" / "public" / "hafflix-logo.png"
_FAVICON_FILE = _BASE_DIR / "frontend" / "app" / "favicon.ico"
_ICON_FILE = _BASE_DIR / "frontend" / "app" / "icon.png"

# Encode assets as base64 data URIs for instant, zero-failure rendering
if _LOGO_FILE.exists():
    _LOGO_B64 = f"data:image/png;base64,{base64.b64encode(_LOGO_FILE.read_bytes()).decode('ascii')}"
else:
    _LOGO_B64 = "/hafflix-logo.png"

if _FAVICON_FILE.exists():
    _FAVICON_B64 = f"data:image/x-icon;base64,{base64.b64encode(_FAVICON_FILE.read_bytes()).decode('ascii')}"
else:
    _FAVICON_B64 = "/favicon.ico"

if _ICON_FILE.exists():
    _ICON_B64 = f"data:image/png;base64,{base64.b64encode(_ICON_FILE.read_bytes()).decode('ascii')}"
else:
    _ICON_B64 = "/hafflix-logo.png"

DOCS_HTML = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Hafflix API</title>
  
  <!-- Hafflix Official Favicon -->
  <link rel="icon" type="image/x-icon" href="{_FAVICON_B64}" />
  <link rel="icon" type="image/png" sizes="32x32" href="{_ICON_B64}" />
  <link rel="apple-touch-icon" href="{_ICON_B64}" />
  
  <!-- Inter Google Font (Only Inter font everywhere) -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&display=swap" rel="stylesheet">

  <style>
    :root {{
      --font-inter: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --bg-canvas: #0A0A0A;
      --bg-surface: #0F0F0F;
      --bg-card: #141414;
      --border-subtle: #1F1F1F;
      --border-active: #333333;
      --brand-red: #E50914;
      --brand-red-hover: #F40612;
      --text-primary: #FFFFFF;
      --text-secondary: #A8A8A8;
      --text-muted: #666666;
      
      /* Scalar CSS Variable Overrides */
      --scalar-font: var(--font-inter) !important;
      --scalar-font-code: var(--font-inter) !important;
      --scalar-color-1: #FFFFFF;
      --scalar-color-2: #A8A8A8;
      --scalar-color-3: #737373;
      --scalar-color-accent: #E50914;
      --scalar-background-1: #0A0A0A;
      --scalar-background-2: #141414;
      --scalar-background-3: #1A1A1A;
      --scalar-border-color: #222222;
      --scalar-button-1: #E50914;
      --scalar-button-1-hover: #F40612;
      --scalar-button-1-color: #FFFFFF;
      --scalar-sidebar-background-1: #0F0F0F;
      --scalar-sidebar-item-hover-background: #181818;
      --scalar-sidebar-item-active-background: #222222;
      --scalar-sidebar-color-1: #FFFFFF;
      --scalar-sidebar-color-2: #A8A8A8;
      --scalar-sidebar-border-color: #1F1F1F;
      --refs-header-height: 0px !important;
      --refs-sidebar-height: 100% !important;
      --scalar-sidebar-height: 100% !important;
    }}

    /* Global reset & typography enforcement: INTER ONLY EVERYWHERE */
    *, *::before, *::after {{
      box-sizing: border-box;
      font-family: var(--font-inter) !important;
    }}

    code, pre, kbd, samp, .scalar-code {{
      font-family: var(--font-inter) !important;
    }}

    html, body {{
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      height: 100% !important;
      overflow: hidden !important;
      background-color: var(--bg-canvas) !important;
      color: var(--text-primary) !important;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }}

    /* ----------------------------------------------------------------------- */
    /* Hafflix Header (Clean, Matches Frontend /admin, Zero Pills)             */
    /* ----------------------------------------------------------------------- */
    .hafflix-header {{
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      z-index: 50 !important;
      width: 100% !important;
      height: 65px !important;
      background-color: var(--bg-surface) !important;
      border-bottom: none !important;
      box-sizing: border-box !important;
      display: flex !important;
      align-items: center !important;
      isolation: isolate !important;
    }}

    .header-inner {{
      width: 100%;
      height: 64px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 24px;
      box-sizing: border-box;
    }}

    @media (min-width: 1024px) {{
      .header-inner {{
        padding: 0 32px;
      }}
    }}

    @media (min-width: 1280px) {{
      .header-inner {{
        padding: 0 40px;
      }}
    }}

    .header-left {{
      display: flex;
      align-items: center;
      gap: 10px;
    }}

    .header-right {{
      display: flex;
      align-items: center;
      gap: 12px;
    }}

    .back-link {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 14px;
      background: #1A1A1A;
      color: #FFFFFF;
      border: 1px solid #333333;
      border-radius: 8px;
      text-decoration: none;
      font-family: var(--font-inter);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      transition: all 150ms ease-out;
      cursor: pointer;
    }}

    .back-link:hover {{
      background: #262626;
      border-color: #555555;
      color: #FFFFFF;
    }}

    .back-link svg {{
      transition: transform 150ms ease-out;
    }}

    .back-link:hover svg {{
      transform: translateX(-2px);
    }}

    .brand-link {{
      display: flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      cursor: pointer;
    }}

    .brand-logo-img {{
      height: 24px;
      width: auto;
      display: block;
      object-fit: contain;
    }}

    .brand-badge {{
      font-family: var(--font-inter);
      font-size: 13px;
      font-weight: 600;
      line-height: 1.5;
      letter-spacing: normal;
      color: #FFFFFF;
      display: inline-block;
    }}

    /* ----------------------------------------------------------------------- */
    /* Viewport Layout & Natural Scrolling: Zero Blocker Shields               */
    /* ----------------------------------------------------------------------- */
    #docs-viewport {{
      position: fixed !important;
      top: 65px !important;
      bottom: 0 !important;
      left: 0 !important;
      right: 0 !important;
      overflow: hidden !important;
    }}

    #docs-viewport > .scalar-app,
    #docs-viewport .references-layout {{
      position: absolute !important;
      inset: 0 !important;
      height: 100% !important;
      max-height: 100% !important;
      overflow: hidden !important;
    }}

    /* HeadlessUI portal containers must never cover the screen or block pointer/wheel events */
    #headlessui-portal-root {{
      pointer-events: none !important;
      position: static !important;
      width: 0 !important;
      height: 0 !important;
      overflow: visible !important;
    }}

    #headlessui-portal-root > * {{
      pointer-events: auto !important;
    }}

    aside.t-doc__sidebar {{
      height: 100% !important;
      max-height: 100% !important;
      top: 0 !important;
      display: flex !important;
      flex-direction: column !important;
      overflow: hidden !important;
      background-color: var(--bg-surface) !important;
      border-right: 1px solid var(--border-subtle) !important;
      box-sizing: border-box !important;
    }}

    /* Sidebar list stays completely fixed in place and never scrolls down */
    aside.t-doc__sidebar ul {{
      flex: 1 1 auto !important;
      min-height: 0 !important;
      overflow: hidden !important;
      padding-bottom: 24px !important;
      box-sizing: border-box !important;
    }}

    /* Hide empty spacer in aside so list has full natural height */
    aside.t-doc__sidebar > div:last-child {{
      display: none !important;
    }}

    /* Main documentation area scrolls cleanly and naturally from top to bottom */
    .references-rendered {{
      height: 100% !important;
      max-height: 100% !important;
      overflow-y: auto !important;
      overflow-x: hidden !important;
      -webkit-overflow-scrolling: touch !important;
      box-sizing: border-box !important;
    }}

    .narrow-references-container {{
      height: auto !important;
      max-height: none !important;
      overflow-y: visible !important;
      overflow-x: visible !important;
      padding-bottom: 120px !important;
      box-sizing: border-box !important;
    }}

    /* ----------------------------------------------------------------------- */
    /* Complete Removal of Client Libraries, OpenAPI 3.1.0, AI, and MCP        */
    /* ----------------------------------------------------------------------- */
    /* Hide Client Libraries section */
    .scalar-reference-intro-clients,
    .client-libraries-heading,
    .section-column:has(.scalar-reference-intro-clients),
    .introduction-card:has(.scalar-reference-intro-clients) {{
      display: none !important;
    }}

    /* Hide Ask AI button in sidebar & AI Agent container */
    .agent-scalar-container,
    [class*="agent-scalar"],
    .ask-ai {{
      display: none !important;
    }}

    /* Hide Generate MCP cards & buttons */
    .scalar-mcp-layer,
    [class*="mcp-layer"],
    [data-testid*="mcp"] {{
      display: none !important;
    }}

    /* Hide Scalar Toolbar (Developer Tools, Configure, Share, Deploy) */
    .api-reference-toolbar,
    .references-developer-tools {{
      display: none !important;
    }}

    /* Hide Powered by Scalar & theme switcher */
    .darklight-reference,
    [class*="darklight-reference"],
    .scalar-footer,
    [class*="poweredBy"],
    a[href*="scalar.com"] {{
      display: none !important;
    }}
  </style>
</head>
<body>
  <!-- Hafflix Clean Header -->
  <header class="hafflix-header">
    <div class="header-inner">
      <div class="header-left">
        <a href="/docs" aria-label="Hafflix API" class="brand-link">
          <img src="{_LOGO_B64}" alt="Hafflix" class="brand-logo-img" />
          <span class="brand-badge">API</span>
        </a>
      </div>
      <div class="header-right">
        <a id="back-to-frontend" href="http://localhost:3000" class="back-link" aria-label="Back to frontend">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
          <span>BACK</span>
        </a>
      </div>
    </div>
  </header>

  <!-- Scalar API Reference Container -->
  <div id="docs-viewport">
    <script
      id="api-reference"
      data-url="/openapi.json"
      data-configuration='{{"theme":"none","darkMode":true,"showSidebar":true,"hideDownloadButton":true,"hideTestRequestButton":false,"hideClientButton":true,"searchHotKey":"k","agent":{{"disabled":true}},"metaData":{{"title":"Hafflix API"}}}}'
      src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </div>

  <!-- Runtime DOM Purge Script for Dynamic Elements -->
  <script>
    (function() {{
      const purge = () => {{
        // Remove Ask AI button in sidebar specifically
        document.querySelectorAll("aside button").forEach(el => {{
          const txt = (el.textContent || "").trim().toLowerCase();
          if (txt.includes("ask ai") || txt.includes("ai agent")) {{
            el.remove();
          }}
        }});

        // Remove MCP cards & layers
        document.querySelectorAll(".scalar-mcp-layer, [class*='mcp-layer'], .darklight-reference, .api-reference-toolbar, .references-developer-tools, .agent-scalar-container").forEach(el => el.remove());

        // Remove Client Libraries intro card safely
        document.querySelectorAll(".scalar-reference-intro-clients, .client-libraries-heading").forEach(el => {{
          const col = el.closest(".section-column") || el.closest(".introduction-card");
          if (col && col !== document.body && !col.contains(document.querySelector(".references-rendered"))) {{
            col.remove();
          }}
        }});

        // Remove OpenAPI 3.1.0 text & badge safely
        document.querySelectorAll(".badge, span").forEach(el => {{
          if ((el.textContent || "").trim() === "OpenAPI 3.1.0") {{
            el.remove();
          }}
        }});

        // Purge any scalar.com footer links
        document.querySelectorAll("a[href*='scalar.com']").forEach(a => {{
          const parent = a.closest(".darklight-reference");
          if (parent) parent.remove();
          else a.remove();
        }});

        // Forward sidebar wheel scroll to main documentation and lock sidebar at top
        const aside = document.querySelector("aside");
        if (aside && !aside.__wheelBound) {{
          aside.__wheelBound = true;
          aside.addEventListener("wheel", (e) => {{
            const main = document.querySelector(".references-rendered");
            if (main) {{
              main.scrollTop += e.deltaY;
            }}
          }}, {{ passive: true }});
        }}
        const ul = document.querySelector("aside ul");
        if (ul && ul.scrollTop !== 0) {{
          ul.scrollTop = 0;
        }}
      }};

      const backBtn = document.getElementById("back-to-frontend");
      if (backBtn) {{
        const port = window.location.port;
        if (port === "8000") {{
          backBtn.href = window.location.protocol + "//" + window.location.hostname + ":3000/";
        }} else {{
          backBtn.href = "/";
        }}
      }}

      purge();
      const obs = new MutationObserver(purge);
      obs.observe(document.documentElement, {{ childList: true, subtree: true }});
      setInterval(purge, 400);
      window.addEventListener("DOMContentLoaded", purge);
      window.addEventListener("load", purge);
    }})();
  </script>
</body>
</html>
"""


@router.api_route("/docs", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def get_docs() -> HTMLResponse:
    """Hafflix API Documentation."""
    return HTMLResponse(content=DOCS_HTML)


@router.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
async def get_favicon():
    """Serve official Hafflix favicon."""
    if _FAVICON_FILE.exists():
        return FileResponse(_FAVICON_FILE, media_type="image/x-icon")
    return Response(status_code=404)


@router.api_route("/hafflix-logo.png", methods=["GET", "HEAD"], include_in_schema=False)
async def get_logo():
    """Serve official Hafflix logo for documentation and branding."""
    if _LOGO_FILE.exists():
        return FileResponse(_LOGO_FILE, media_type="image/png")
    return Response(status_code=404)


@router.api_route("/docs/swagger", methods=["GET", "HEAD"], include_in_schema=False)
async def redirect_swagger() -> RedirectResponse:
    """Redirect legacy swagger path to unified /docs."""
    return RedirectResponse(url="/docs", status_code=307)


@router.api_route("/docs/scalar", methods=["GET", "HEAD"], include_in_schema=False)
async def redirect_scalar() -> RedirectResponse:
    """Redirect /docs/scalar to /docs."""
    return RedirectResponse(url="/docs", status_code=307)


@router.api_route("/docs/redoc", methods=["GET", "HEAD"], include_in_schema=False)
async def redirect_redoc_view() -> RedirectResponse:
    """Redirect legacy redoc path to unified /docs."""
    return RedirectResponse(url="/docs", status_code=307)


@router.api_route("/redoc", methods=["GET", "HEAD"], include_in_schema=False)
async def redirect_redoc() -> RedirectResponse:
    """Redirect legacy /redoc to /docs."""
    return RedirectResponse(url="/docs", status_code=307)
