import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Exact 5 Hafflix Cinema Tokens
        cinema: {
          black: "#08080A",
          surface: "#121215",
          border: "#222226",
          muted: "#8E8E93",
          white: "#FFFFFF",
        },
        // Functional indicators (strictly desaturated, non-glowing)
        status: {
          success: "#34C759",
          error: "#FF453A",
          running: "#30B0C7",
          pending: "#F59E0B",
        },
        // Legacy compat tokens mapped directly to cinema palette
        border: "#222226",
        input: "#222226",
        ring: "#8E8E93",
        background: "#08080A",
        foreground: "#FFFFFF",
        primary: {
          DEFAULT: "#FFFFFF",
          foreground: "#08080A",
        },
        secondary: {
          DEFAULT: "#121215",
          foreground: "#FFFFFF",
        },
        destructive: {
          DEFAULT: "#FF453A",
          foreground: "#FFFFFF",
        },
        muted: {
          DEFAULT: "#121215",
          foreground: "#8E8E93",
        },
        accent: {
          DEFAULT: "#1E1E24",
          foreground: "#FFFFFF",
        },
        popover: {
          DEFAULT: "#121215",
          foreground: "#FFFFFF",
        },
        card: {
          DEFAULT: "#121215",
          foreground: "#FFFFFF",
        },
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "SF Pro Display",
          "SF Pro Text",
          "Inter",
          "Geist",
          "system-ui",
          "sans-serif",
        ],
        mono: [
          "SF Mono",
          "Geist Mono",
          "JetBrains Mono",
          "Menlo",
          "Monaco",
          "Courier New",
          "monospace",
        ],
      },
      fontSize: {
        "cinema-title": [
          "0.9375rem",
          { lineHeight: "1.25", letterSpacing: "-0.015em", fontWeight: "600" },
        ],
        "cinema-body": [
          "0.8125rem",
          { lineHeight: "1.4", letterSpacing: "-0.005em", fontWeight: "400" },
        ],
        "cinema-body-med": [
          "0.8125rem",
          { lineHeight: "1.4", letterSpacing: "-0.005em", fontWeight: "500" },
        ],
        "cinema-caption": [
          "0.6875rem",
          { lineHeight: "1.3", letterSpacing: "0.01em", fontWeight: "500" },
        ],
        "cinema-mono": [
          "0.6875rem",
          { lineHeight: "1.0", letterSpacing: "0em", fontWeight: "400" },
        ],
      },
      borderRadius: {
        cinema: "8px",
        "cinema-sm": "6px",
      },
      animation: {
        "cinema-fade": "cinemaFade 150ms ease-out forwards",
      },
      keyframes: {
        cinemaFade: {
          "0%": { opacity: "0" },
          "100%": { opacity: "1" },
        },
      },
    },
  },
  plugins: [],
};

export default config;
