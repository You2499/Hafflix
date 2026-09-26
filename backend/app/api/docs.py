from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import HTMLResponse, RedirectResponse

router = APIRouter(tags=["documentation"])

DOCS_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Hafflix Cinema v3 — API Reference</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🎬</text></svg>">
  
  <!-- Inter & JetBrains Mono Google Fonts -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap" rel="stylesheet">
  
  <!-- Swagger UI Assets -->
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css" />
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-standalone-preset.js"></script>

  <!-- ReDoc Asset -->
  <script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>

  <style>
    :root {
      --bg-canvas: #0A0A0A;
      --bg-surface: #141414;
      --bg-elevated: #1C1C1C;
      --bg-input: #161616;
      --border-subtle: #262626;
      --border-strong: #383838;
      --text-primary: #FFFFFF;
      --text-secondary: #D4D4D4;
      --text-muted: #8E8E8E;
      --accent-red: #E60023;
      --accent-red-hover: #F40612;
      --accent-red-glow: rgba(230, 0, 35, 0.35);
      --accent-cyan: #00D4FF;
      --accent-green: #33D17A;
      --accent-amber: #F59E0B;
      --accent-purple: #A78BFA;
      --font-sans: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: 'JetBrains Mono', 'Fira Code', ui-monospace, monospace;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background-color: var(--bg-canvas);
      color: var(--text-primary);
      font-family: var(--font-sans);
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      overflow-x: hidden;
    }

    /* ----------------------------------------------------------------------- */
    /* Hafflix Cinema Header & View Navigation Bar                             */
    /* ----------------------------------------------------------------------- */
    .hafflix-navbar {
      position: sticky;
      top: 0;
      z-index: 1000;
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 62px;
      padding: 0 24px;
      background: rgba(10, 10, 10, 0.94);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      border-bottom: 1px solid var(--border-subtle);
    }

    .nav-left {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .brand-link {
      display: flex;
      align-items: center;
      gap: 9px;
      text-decoration: none;
      color: var(--text-primary);
    }

    .brand-logo {
      font-size: 20px;
      font-weight: 800;
      letter-spacing: -0.5px;
      color: var(--accent-red);
      text-shadow: 0 0 16px var(--accent-red-glow);
    }

    .brand-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--text-secondary);
      letter-spacing: 0.2px;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 9px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      letter-spacing: 0.3px;
    }

    .badge-version {
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: var(--text-secondary);
      font-family: var(--font-mono);
    }

    .badge-status {
      background: rgba(51, 209, 122, 0.12);
      border: 1px solid rgba(51, 209, 122, 0.3);
      color: var(--accent-green);
    }

    .pulse-dot {
      width: 6px;
      height: 6px;
      background-color: var(--accent-green);
      border-radius: 50%;
      box-shadow: 0 0 8px var(--accent-green);
      animation: pulse-glow 2s infinite ease-in-out;
    }

    @keyframes pulse-glow {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.85); }
    }

    /* View Switcher */
    .view-switcher {
      display: flex;
      align-items: center;
      background: #161616;
      border: 1px solid var(--border-subtle);
      border-radius: 10px;
      padding: 3px;
      gap: 3px;
    }

    .view-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 15px;
      border-radius: 7px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.18s ease;
    }

    .view-btn:hover {
      color: var(--text-primary);
      background: rgba(255, 255, 255, 0.05);
    }

    .view-btn.active {
      background: var(--accent-red);
      color: #FFFFFF;
      box-shadow: 0 2px 10px rgba(230, 0, 35, 0.4);
    }

    .nav-right {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .nav-link {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--text-secondary);
      text-decoration: none;
      font-size: 13px;
      font-weight: 500;
      padding: 6px 12px;
      border-radius: 7px;
      border: 1px solid transparent;
      transition: all 0.15s ease;
    }

    .nav-link:hover {
      color: #FFFFFF;
      background: #1C1C1C;
      border-color: var(--border-subtle);
    }

    .nav-link-spec {
      font-family: var(--font-mono);
      font-size: 12px;
      background: rgba(0, 212, 255, 0.08);
      border-color: rgba(0, 212, 255, 0.25);
      color: var(--accent-cyan);
    }

    .nav-link-spec:hover {
      background: rgba(0, 212, 255, 0.18);
      border-color: var(--accent-cyan);
      color: #FFFFFF;
    }

    /* ----------------------------------------------------------------------- */
    /* View Containers                                                         */
    /* ----------------------------------------------------------------------- */
    .view-container {
      display: none;
      width: 100%;
      min-height: calc(100vh - 62px);
    }

    .view-container.active {
      display: block;
    }

    #view-scalar {
      height: calc(100vh - 62px);
      width: 100%;
    }

    /* ----------------------------------------------------------------------- */
    /* Swagger UI Hafflix Cinema Obsidian Theme                                */
    /* ----------------------------------------------------------------------- */
    #swagger-container {
      max-width: 1420px;
      margin: 0 auto;
      padding: 28px 24px 80px;
    }

    .swagger-ui {
      color: var(--text-secondary) !important;
      font-family: var(--font-sans) !important;
    }

    .swagger-ui .topbar {
      display: none !important;
    }

    .swagger-ui,
    .swagger-ui .wrapper,
    .swagger-ui .scheme-container,
    .swagger-ui section.models {
      background-color: transparent !important;
      border-color: var(--border-subtle) !important;
    }

    .swagger-ui .info {
      margin: 16px 0 32px !important;
    }

    .swagger-ui .info .title {
      color: #FFFFFF !important;
      font-size: 34px !important;
      font-weight: 800 !important;
      letter-spacing: -0.9px !important;
      font-family: var(--font-sans) !important;
    }

    .swagger-ui .info .title small {
      background: rgba(230, 0, 35, 0.15) !important;
      color: var(--accent-red) !important;
      border: 1px solid rgba(230, 0, 35, 0.3) !important;
      border-radius: 9999px !important;
      padding: 3px 10px !important;
      font-size: 12px !important;
      font-family: var(--font-mono) !important;
      vertical-align: middle !important;
    }

    .swagger-ui .info p,
    .swagger-ui .info li {
      color: var(--text-secondary) !important;
      font-size: 14px !important;
      line-height: 1.65 !important;
    }

    .swagger-ui .info a {
      color: var(--accent-cyan) !important;
      text-decoration: none !important;
    }

    .swagger-ui .scheme-container {
      background: var(--bg-surface) !important;
      border: 1px solid var(--border-subtle) !important;
      border-radius: 12px !important;
      padding: 16px 22px !important;
      margin-bottom: 28px !important;
      box-shadow: none !important;
    }

    .swagger-ui .schemes > label {
      color: var(--text-muted) !important;
      font-size: 12px !important;
      font-weight: 600 !important;
      text-transform: uppercase !important;
      letter-spacing: 0.5px !important;
    }

    .swagger-ui .opblock-tag {
      color: #FFFFFF !important;
      font-size: 19px !important;
      font-weight: 700 !important;
      border-bottom: 1px solid var(--border-subtle) !important;
      padding: 20px 0 10px 0 !important;
      margin: 32px 0 14px 0 !important;
      font-family: var(--font-sans) !important;
    }

    .swagger-ui .opblock-tag small {
      color: var(--text-muted) !important;
      font-size: 13px !important;
      font-weight: 400 !important;
      padding-left: 10px !important;
    }

    /* Operation Cards */
    .swagger-ui .opblock {
      background: var(--bg-surface) !important;
      border: 1px solid var(--border-subtle) !important;
      border-radius: 12px !important;
      margin-bottom: 12px !important;
      box-shadow: none !important;
      transition: border-color 0.2s ease, box-shadow 0.2s ease, transform 0.1s ease !important;
    }

    .swagger-ui .opblock:hover {
      border-color: var(--border-strong) !important;
    }

    .swagger-ui .opblock .opblock-summary {
      padding: 13px 18px !important;
      border-color: var(--border-subtle) !important;
    }

    .swagger-ui .opblock .opblock-summary-path {
      font-family: var(--font-mono) !important;
      font-size: 13.5px !important;
      color: #FFFFFF !important;
    }

    .swagger-ui .opblock .opblock-summary-description {
      color: var(--text-muted) !important;
      font-size: 13px !important;
    }

    .swagger-ui .opblock .opblock-summary-method {
      font-family: var(--font-mono) !important;
      font-weight: 700 !important;
      font-size: 12px !important;
      border-radius: 6px !important;
      padding: 6px 14px !important;
      text-shadow: none !important;
      min-width: 72px !important;
      text-align: center !important;
      letter-spacing: 0.3px !important;
    }

    /* Method Accent Colors */
    .swagger-ui .opblock.opblock-get {
      border-color: rgba(0, 212, 255, 0.25) !important;
      background: rgba(0, 212, 255, 0.02) !important;
    }
    .swagger-ui .opblock.opblock-get .opblock-summary-method {
      background: var(--accent-cyan) !important;
      color: #000000 !important;
    }

    .swagger-ui .opblock.opblock-post {
      border-color: rgba(230, 0, 35, 0.3) !important;
      background: rgba(230, 0, 35, 0.02) !important;
    }
    .swagger-ui .opblock.opblock-post .opblock-summary-method {
      background: var(--accent-red) !important;
      color: #FFFFFF !important;
    }

    .swagger-ui .opblock.opblock-put {
      border-color: rgba(245, 158, 11, 0.3) !important;
      background: rgba(245, 158, 11, 0.02) !important;
    }
    .swagger-ui .opblock.opblock-put .opblock-summary-method {
      background: var(--accent-amber) !important;
      color: #000000 !important;
    }

    .swagger-ui .opblock.opblock-delete {
      border-color: rgba(255, 77, 77, 0.3) !important;
      background: rgba(255, 77, 77, 0.02) !important;
    }
    .swagger-ui .opblock.opblock-delete .opblock-summary-method {
      background: #FF4D4D !important;
      color: #FFFFFF !important;
    }

    .swagger-ui .opblock.opblock-patch {
      border-color: rgba(167, 139, 250, 0.3) !important;
      background: rgba(167, 139, 250, 0.02) !important;
    }
    .swagger-ui .opblock.opblock-patch .opblock-summary-method {
      background: var(--accent-purple) !important;
      color: #000000 !important;
    }

    .swagger-ui .opblock.opblock-head .opblock-summary-method {
      background: #94A3B8 !important;
      color: #000000 !important;
    }

    /* Operation Body (expanded) */
    .swagger-ui .opblock-body {
      background: #0D0D0D !important;
      border-top: 1px solid var(--border-subtle) !important;
      padding: 18px 22px !important;
    }

    .swagger-ui .opblock-description-wrapper,
    .swagger-ui .opblock-external-docs-wrapper,
    .swagger-ui .opblock-title_normal {
      color: var(--text-secondary) !important;
    }

    .swagger-ui .opblock-section-header {
      background: transparent !important;
      box-shadow: none !important;
      border-bottom: 1px solid var(--border-subtle) !important;
      padding: 8px 0 !important;
    }

    .swagger-ui .opblock-section-header h4 {
      color: #FFFFFF !important;
      font-size: 14px !important;
      font-weight: 700 !important;
      font-family: var(--font-sans) !important;
    }

    /* Parameters & Schema Tables */
    .swagger-ui table thead tr th,
    .swagger-ui table thead tr td {
      color: var(--text-muted) !important;
      border-bottom: 1px solid var(--border-subtle) !important;
      font-size: 11px !important;
      text-transform: uppercase !important;
      letter-spacing: 0.6px !important;
      font-family: var(--font-sans) !important;
    }

    .swagger-ui .parameters-col_name {
      color: #FFFFFF !important;
    }

    .swagger-ui .parameters-col_description {
      color: var(--text-secondary) !important;
    }

    .swagger-ui .parameter__name {
      color: #FFFFFF !important;
      font-weight: 600 !important;
      font-family: var(--font-mono) !important;
      font-size: 13px !important;
    }

    .swagger-ui .parameter__name.required::after {
      color: var(--accent-red) !important;
    }

    .swagger-ui .parameter__type {
      color: var(--accent-cyan) !important;
      font-family: var(--font-mono) !important;
      font-size: 12px !important;
    }

    .swagger-ui .parameter__in {
      color: var(--text-muted) !important;
      font-size: 11px !important;
      font-family: var(--font-mono) !important;
    }

    /* Inputs, Selects & Forms */
    .swagger-ui input[type=text],
    .swagger-ui input[type=password],
    .swagger-ui input[type=search],
    .swagger-ui input[type=email],
    .swagger-ui input[type=file],
    .swagger-ui textarea,
    .swagger-ui select {
      background: var(--bg-input) !important;
      border: 1px solid var(--border-strong) !important;
      border-radius: 8px !important;
      color: #FFFFFF !important;
      padding: 8px 12px !important;
      font-family: var(--font-mono) !important;
      font-size: 13px !important;
      outline: none !important;
      transition: border-color 0.2s ease, box-shadow 0.2s ease !important;
    }

    .swagger-ui input:focus,
    .swagger-ui textarea:focus,
    .swagger-ui select:focus {
      border-color: var(--accent-red) !important;
      box-shadow: 0 0 0 2px var(--accent-red-glow) !important;
    }

    /* Interactive Buttons */
    .swagger-ui .btn {
      border-radius: 8px !important;
      font-family: var(--font-sans) !important;
      font-weight: 600 !important;
      font-size: 13px !important;
      padding: 8px 18px !important;
      border: 1px solid var(--border-strong) !important;
      background: #1E1E1E !important;
      color: #FFFFFF !important;
      transition: all 0.2s ease !important;
      box-shadow: none !important;
      cursor: pointer !important;
    }

    .swagger-ui .btn:hover {
      background: #282828 !important;
      border-color: #555555 !important;
    }

    .swagger-ui .btn.execute {
      background: var(--accent-red) !important;
      border-color: var(--accent-red) !important;
      color: #FFFFFF !important;
      box-shadow: 0 2px 8px var(--accent-red-glow) !important;
    }

    .swagger-ui .btn.execute:hover {
      background: var(--accent-red-hover) !important;
      border-color: var(--accent-red-hover) !important;
      box-shadow: 0 4px 14px var(--accent-red-glow) !important;
    }

    .swagger-ui .btn.try-out__btn {
      background: rgba(255, 255, 255, 0.08) !important;
      border-color: rgba(255, 255, 255, 0.16) !important;
      color: #FFFFFF !important;
    }

    .swagger-ui .btn.try-out__btn:hover {
      background: rgba(255, 255, 255, 0.16) !important;
    }

    .swagger-ui .btn.cancel {
      border-color: #FF4D4D !important;
      color: #FF4D4D !important;
    }

    /* Code Blocks, Responses, and JSON Previews */
    .swagger-ui .highlight-code,
    .swagger-ui .microlight,
    .swagger-ui pre {
      background: #050505 !important;
      border: 1px solid var(--border-subtle) !important;
      border-radius: 8px !important;
      color: #E2E8F0 !important;
      font-family: var(--font-mono) !important;
      font-size: 13px !important;
      padding: 12px 16px !important;
    }

    .swagger-ui .response-col_status {
      font-family: var(--font-mono) !important;
      font-weight: 700 !important;
      color: var(--accent-green) !important;
    }

    .swagger-ui .response-col_description {
      color: var(--text-secondary) !important;
    }

    .swagger-ui .responses-inner h4,
    .swagger-ui .responses-inner h5 {
      color: #FFFFFF !important;
      font-family: var(--font-sans) !important;
    }

    /* Models & Schemas Section */
    .swagger-ui section.models {
      border: 1px solid var(--border-subtle) !important;
      border-radius: 12px !important;
      background: var(--bg-surface) !important;
      margin-top: 40px !important;
      padding: 0 !important;
    }

    .swagger-ui section.models h4 {
      color: #FFFFFF !important;
      border-bottom: 1px solid var(--border-subtle) !important;
      padding: 16px 20px !important;
      margin: 0 !important;
      font-size: 16px !important;
      font-weight: 700 !important;
      font-family: var(--font-sans) !important;
    }

    .swagger-ui .model-box {
      background: #0E0E0E !important;
      padding: 14px 18px !important;
    }

    .swagger-ui .model {
      color: var(--text-secondary) !important;
      font-family: var(--font-mono) !important;
    }

    .swagger-ui .model-title {
      color: #FFFFFF !important;
      font-family: var(--font-mono) !important;
      font-weight: 600 !important;
    }

    .swagger-ui .prop-type {
      color: var(--accent-cyan) !important;
    }

    .swagger-ui .prop-format {
      color: var(--text-muted) !important;
    }

    /* Arrow Icons and Accents */
    .swagger-ui .model-box-control:focus,
    .swagger-ui .models-control:focus,
    .swagger-ui .opblock-summary-control:focus {
      outline: none !important;
    }

    .swagger-ui svg.arrow {
      fill: var(--text-muted) !important;
    }

    .swagger-ui .loading-container {
      padding: 40px 0 !important;
    }

    .swagger-ui .loading-container .loading:after {
      border-color: var(--accent-red) transparent var(--accent-red) transparent !important;
    }
  </style>
</head>
<body>

  <!-- Top Navigation Header -->
  <header class="hafflix-navbar">
    <div class="nav-left">
      <a href="/docs" class="brand-link">
        <span class="brand-logo">HAFFLIX</span>
        <span class="brand-title">CINEMA API</span>
      </a>
      <span class="badge badge-version">v3.0.0</span>
      <span class="badge badge-status">
        <span class="pulse-dot"></span> 8000 LIVE
      </span>
    </div>

    <!-- View Mode Switcher -->
    <div class="view-switcher">
      <button class="view-btn active" id="btn-scalar" onclick="switchView('scalar')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
          <polyline points="2 17 12 22 22 17"></polyline>
          <polyline points="2 12 12 17 22 12"></polyline>
        </svg>
        Modern Explorer
      </button>
      <button class="view-btn" id="btn-swagger" onclick="switchView('swagger')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
          <line x1="8" y1="21" x2="16" y2="21"></line>
          <line x1="12" y1="17" x2="12" y2="21"></line>
        </svg>
        Cinema Swagger
      </button>
      <button class="view-btn" id="btn-redoc" onclick="switchView('redoc')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
        </svg>
        ReDoc
      </button>
    </div>

    <!-- External Links -->
    <div class="nav-right">
      <a href="http://127.0.0.1:3000" target="_blank" class="nav-link">
        <span>🎬</span> Frontend
      </a>
      <a href="http://127.0.0.1:3000/admin" target="_blank" class="nav-link">
        <span>⚙</span> Admin
      </a>
      <a href="/openapi.json" target="_blank" class="nav-link nav-link-spec">
        <span>{ }</span> Spec
      </a>
    </div>
  </header>

  <!-- View 1: Scalar Modern Explorer -->
  <div id="view-scalar" class="view-container active">
    <script
      id="api-reference"
      data-url="/openapi.json"
      data-configuration='{
        "theme": "saturn",
        "darkMode": true,
        "showSidebar": true,
        "customCss": ":root { --scalar-font: Inter, -apple-system, sans-serif; --scalar-font-code: JetBrains Mono, monospace; --scalar-color-accent: #e60023; --scalar-background-1: #0a0a0a; --scalar-background-2: #141414; --scalar-background-3: #1a1a1a; --scalar-border-color: #262626; --scalar-button-1: #e60023; --scalar-button-1-hover: #f40612; }"
      }'
      src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </div>

  <!-- View 2: Cinema Dark Swagger UI -->
  <div id="view-swagger" class="view-container">
    <div id="swagger-container">
      <div id="swagger-ui"></div>
    </div>
  </div>

  <!-- View 3: ReDoc Dark Reference -->
  <div id="view-redoc" class="view-container">
    <div id="redoc-mount"></div>
  </div>

  <script>
    let swaggerInitialized = false;
    let redocInitialized = false;

    function switchView(viewName) {
      try {
        localStorage.setItem("hafflix_docs_view", viewName);
      } catch (e) {}

      // Update switcher buttons
      document.querySelectorAll(".view-btn").forEach(btn => btn.classList.remove("active"));
      const activeBtn = document.getElementById("btn-" + viewName);
      if (activeBtn) activeBtn.classList.add("active");

      // Update containers
      document.querySelectorAll(".view-container").forEach(c => c.classList.remove("active"));
      const targetContainer = document.getElementById("view-" + viewName);
      if (targetContainer) targetContainer.classList.add("active");

      // Lazy load Swagger UI on first activation
      if (viewName === "swagger" && !swaggerInitialized) {
        initSwagger();
      }

      // Lazy load ReDoc on first activation
      if (viewName === "redoc" && !redocInitialized) {
        initRedoc();
      }
    }

    function initSwagger() {
      swaggerInitialized = true;
      SwaggerUIBundle({
        url: "/openapi.json",
        dom_id: "#swagger-ui",
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIStandalonePreset
        ],
        plugins: [
          SwaggerUIBundle.plugins.DownloadUrl
        ],
        layout: "BaseLayout"
      });
    }

    function initRedoc() {
      redocInitialized = true;
      if (window.Redoc) {
        Redoc.init('/openapi.json', {
          theme: {
            colors: {
              primary: { main: '#e60023' },
              text: { primary: '#ffffff', secondary: '#a8a8a8' },
              http: {
                get: '#00d4ff',
                post: '#e60023',
                put: '#f59e0b',
                delete: '#ff4d4d'
              }
            },
            typography: {
              fontFamily: "Inter, sans-serif",
              headings: { fontFamily: "Inter, sans-serif" },
              code: { fontFamily: "JetBrains Mono, monospace" }
            },
            sidebar: {
              backgroundColor: '#0a0a0a',
              textColor: '#d4d4d4',
              activeTextColor: '#e60023'
            },
            rightPanel: {
              backgroundColor: '#141414'
            }
          }
        }, document.getElementById('redoc-mount'));
      }
    }

    // Keyboard Shortcuts: 1 = Modern, 2 = Swagger, 3 = ReDoc
    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.key === "1") switchView("scalar");
      if (e.key === "2") switchView("swagger");
      if (e.key === "3") switchView("redoc");
    });

    // Check URL query parameters or saved preference on load
    window.addEventListener("DOMContentLoaded", () => {
      const urlParams = new URLSearchParams(window.location.search);
      const queryView = urlParams.get("view") || urlParams.get("ui");
      const savedView = queryView || localStorage.getItem("hafflix_docs_view") || "scalar";
      switchView(savedView);
    });
  </script>
</body>
</html>
"""


@router.api_route("/docs", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def get_docs() -> HTMLResponse:
    """Cinema v3 API Documentation & Interactive Explorer."""
    return HTMLResponse(content=DOCS_HTML)


@router.api_route("/docs/swagger", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def get_docs_swagger() -> HTMLResponse:
    """Direct link to Cinema Dark Swagger UI."""
    return HTMLResponse(
        content=DOCS_HTML.replace('localStorage.getItem("hafflix_docs_view") || "scalar"', '"swagger"')
    )


@router.api_route("/docs/scalar", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def get_docs_scalar() -> HTMLResponse:
    """Direct link to Modern Scalar API Explorer."""
    return HTMLResponse(
        content=DOCS_HTML.replace('localStorage.getItem("hafflix_docs_view") || "scalar"', '"scalar"')
    )


@router.api_route("/docs/redoc", methods=["GET", "HEAD"], response_class=HTMLResponse, include_in_schema=False)
async def get_docs_redoc() -> HTMLResponse:
    """Direct link to Cinema Dark ReDoc."""
    return HTMLResponse(
        content=DOCS_HTML.replace('localStorage.getItem("hafflix_docs_view") || "scalar"', '"redoc"')
    )


@router.api_route("/redoc", methods=["GET", "HEAD"], include_in_schema=False)
async def redirect_redoc() -> RedirectResponse:
    """Redirect legacy /redoc to /docs?view=redoc."""
    return RedirectResponse(url="/docs?view=redoc", status_code=307)
