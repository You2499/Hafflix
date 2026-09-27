from __future__ import annotations

import base64
from pathlib import Path
from fastapi import APIRouter, Response
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

router = APIRouter(tags=["documentation"])

# Resolve logo from frontend/public
_LOGO_FILE = Path(__file__).resolve().parents[3] / "frontend" / "public" / "hafflix-logo.png"
if _LOGO_FILE.exists():
    _LOGO_B64 = f"data:image/png;base64,{base64.b64encode(_LOGO_FILE.read_bytes()).decode('ascii')}"
else:
    _LOGO_B64 = "/hafflix-logo.png"

DOCS_HTML = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Hafflix Cinema v3 — API Reference</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🎬</text></svg>">
  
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
      --status-green: #33D17A;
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
      --refs-sidebar-height: calc(100vh - 64px) !important;
      --scalar-sidebar-height: calc(100vh - 64px) !important;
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
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100vh;
      max-height: 100vh;
      overflow: hidden; /* Prevent body scrolling so sidebar and content scroll cleanly */
      background-color: var(--bg-canvas);
      color: var(--text-primary);
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }}

    /* ----------------------------------------------------------------------- */
    /* Hafflix Header (Exact match to Frontend /admin & CinemaHeader)         */
    /* ----------------------------------------------------------------------- */
    .hafflix-header {{
      position: sticky;
      top: 0;
      z-index: 50;
      width: 100%;
      height: 64px;
      background-color: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      isolation: isolate;
      flex-shrink: 0;
    }}

    .header-inner {{
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 24px;
    }}

    .header-left {{
      display: flex;
      align-items: center;
      gap: 10px;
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
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      letter-spacing: -0.01em;
      line-height: 1;
    }}

    .header-right {{
      display: flex;
      align-items: center;
      gap: 12px;
    }}

    .status-pill {{
      display: flex;
      align-items: center;
      gap: 8px;
      height: 36px;
      padding: 0 10px;
      background-color: #181818;
      border: 1px solid #222222;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      color: var(--text-secondary);
      user-select: none;
    }}

    .status-dot {{
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background-color: var(--status-green);
      box-shadow: 0 0 6px rgba(51, 209, 122, 0.4);
    }}

    .chevron-icon {{
      width: 12px;
      height: 12px;
      color: var(--text-muted);
    }}

    /* ----------------------------------------------------------------------- */
    /* Layout & Sidebar Height Constraint (Fixes viewport overflow bug)        */
    /* ----------------------------------------------------------------------- */
    #docs-viewport {{
      width: 100%;
      height: calc(100vh - 64px);
      max-height: calc(100vh - 64px);
      overflow: hidden;
      position: relative;
    }}

    .scalar-app,
    .scalar-api-reference,
    .references-layout {{
      height: calc(100vh - 64px) !important;
      max-height: calc(100vh - 64px) !important;
      overflow: hidden !important;
    }}

    aside.t-doc__sidebar {{
      height: calc(100vh - 64px) !important;
      max-height: calc(100vh - 64px) !important;
      top: 0 !important;
      overflow-y: auto !important;
      padding-bottom: 32px !important;
      background-color: var(--bg-surface) !important;
      border-right: 1px solid var(--border-subtle) !important;
    }}

    .narrow-references-container,
    .references-rendered {{
      height: calc(100vh - 64px) !important;
      max-height: calc(100vh - 64px) !important;
      overflow-y: auto !important;
    }}

    /* ----------------------------------------------------------------------- */
    /* Complete Purge of Scalar AI, MCP, Developer Tools & Scalar Footer      */
    /* ----------------------------------------------------------------------- */
    /* Hide Ask AI button in sidebar */
    aside.t-doc__sidebar > div:first-child button:last-of-type,
    button:has-text("Ask AI"),
    [aria-label*="AI"],
    .ask-ai {{
      display: none !important;
    }}

    /* Hide Generate MCP cards & buttons */
    .scalar-mcp-layer,
    [class*="mcp-layer"],
    [class*="mcp"],
    [class*="Mcp"],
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
  <!-- Hafflix Cinema Official Header -->
  <header class="hafflix-header">
    <div class="header-inner">
      <div class="header-left">
        <a href="/docs" aria-label="Hafflix API Docs" class="brand-link">
          <img src="{_LOGO_B64}" alt="Hafflix" class="brand-logo-img" />
          <span class="brand-badge">Docs</span>
        </a>
      </div>

      <div class="header-right">
        <div class="status-pill">
          <span class="status-dot"></span>
          <span>Ready</span>
          <!-- Lucide ChevronDown Icon -->
          <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </div>
      </div>
    </div>
  </header>

  <!-- Scalar API Reference Container -->
  <div id="docs-viewport">
    <script
      id="api-reference"
      data-url="/openapi.json"
      data-configuration='{{"theme":"none","darkMode":true,"showSidebar":true,"hideDownloadButton":true,"hideTestRequestButton":false,"searchHotKey":"k","metaData":{{"title":"Hafflix Cinema v3 API"}}}}'
      src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </div>

  <!-- Runtime DOM Purge Script for Dynamic Elements -->
  <script>
    (function() {{
      const purge = () => {{
        // Remove MCP cards & layers
        document.querySelectorAll(".scalar-mcp-layer, [class*='mcp-layer'], .darklight-reference, .api-reference-toolbar, .references-developer-tools").forEach(el => el.remove());
        
        // Remove Ask AI button & MCP buttons by text
        document.querySelectorAll("button, div, a").forEach(el => {{
          const txt = (el.textContent || "").trim().toLowerCase();
          if (txt === "ask ai" || txt.includes("generate mcp") || txt.includes("powered by scalar")) {{
            el.remove();
          }}
        }});

        // Purge any scalar.com footer links
        document.querySelectorAll("a[href*='scalar.com']").forEach(a => {{
          const parent = a.closest(".darklight-reference") || a.parentElement;
          if (parent) parent.remove();
          else a.remove();
        }});
      }};

      purge();
      const obs = new MutationObserver(purge);
      obs.observe(document.documentElement, {{ childList: true, subtree: true }});
      setInterval(purge, 500);
      window.addEventListener("DOMContentLoaded", purge);
      window.addEventListener("load", purge);
    }})();
  </script>
</body>
</html>
"""


@router.api_route("/docs", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def get_docs() -> HTMLResponse:
    """Hafflix Cinema v3 API Documentation."""
    return HTMLResponse(content=DOCS_HTML)


@router.get("/hafflix-logo.png", include_in_schema=False)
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
