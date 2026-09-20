import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./core/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Strict Anti-Slop Background Hierarchy
        obsidian: "#08090A",
        surface: "#0F1115",        card: {
          DEFAULT: "#15181E",
          hover: "#1C2028",
          foreground: "#FFFFFF",
        },
        // Architectural Hairline Borders
        architectural: {
          subtle: "rgba(255, 255, 255, 0.08)",
          hover: "rgba(255, 255, 255, 0.14)",
        },
        // Anti-Slop Text Hierarchy
        text: {
          primary: "#FFFFFF",
          secondary: "#94A3B8", // Muted Slate
          tertiary: "#64748B",  // Subtle Ash
        },
        // Restrained Studio Status Palette
        status: {
          pending: {
            DEFAULT: "#64748B",
            bg: "rgba(100, 116, 139, 0.12)",
            border: "rgba(100, 116, 139, 0.25)",
            text: "#94A3B8",
          },
          active: {
            DEFAULT: "#E50914",
            light: "#F40612",
            bg: "rgba(229, 9, 20, 0.14)",
            border: "rgba(229, 9, 20, 0.4)",
            text: "#FF5C5C",
          },
          completed: {
            DEFAULT: "#059669",
            light: "#10B981",
            bg: "rgba(5, 150, 105, 0.12)",
            border: "rgba(5, 150, 105, 0.35)",
            text: "#10B981",
          },
          failed: {
            DEFAULT: "#DC2626",
            light: "#EF4444",
            bg: "rgba(220, 38, 38, 0.12)",
            border: "rgba(220, 38, 38, 0.35)",
            text: "#EF4444",
          },
          // Backwards compatibility bindings
          success: "#10B981",
          error: "#EF4444",
          running: "#E50914",
        },
        // Cinema Aliases Mapped to Strict Architecture
        cinema: {
          black: "#08090A",
          surface: "#0F1115",
          elevated: "#15181E",
          border: "rgba(255, 255, 255, 0.08)",
          muted: "#94A3B8",
          white: "#FFFFFF",
        },
        border: "rgba(255, 255, 255, 0.08)",
        input: "rgba(255, 255, 255, 0.08)",
        ring: "#94A3B8",
        background: "#08090A",
        foreground: "#FFFFFF",
        primary: {
          DEFAULT: "#FFFFFF",
          foreground: "#08090A",
        },
        secondary: {
          DEFAULT: "#0F1115",
          foreground: "#FFFFFF",
        },
        destructive: {
          DEFAULT: "#DC2626",
          foreground: "#FFFFFF",
        },
        muted: {
          DEFAULT: "#0F1115",
          foreground: "#94A3B8",
        },
        // Screenroom (consumer rebuild) tokens — additive, old tokens kept
        sr: {
          ink: {
            DEFAULT: "#07080B",
            well: "#0E0F13",
            raised: "#14161C",
            sunken: "#0B0B0C",
          },
          line: {
            DEFAULT: "rgba(255,255,255,0.08)",
            hover: "rgba(255,255,255,0.14)",
          },
          paper: {
            DEFAULT: "#F4F1E8",
          },
          gilt: {
            DEFAULT: "#D8B36C",
          },
          signal: {
            DEFAULT: "#E50914",
            hover: "#F40612",
          },
        },
      },
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "SF Pro Display",
          "SF Pro Text",
          "system-ui",
          "sans-serif",
        ],
        mono: [
          "JetBrains Mono",
          "SF Mono",
          "ui-monospace",
          "Menlo",
          "Monaco",
          "Consolas",
          "monospace",
        ],
      },
      letterSpacing: {
        "display-tight": "-0.03em",
        display: "-0.02em",
      },
      zIndex: {
        "sr-chrome": "30",
        "sr-dim": "40",
        "sr-dialog": "70",
      },
      borderRadius: {
        DEFAULT: "6px",
        card: "8px",
        cinema: "8px",
        "cinema-sm": "6px",
      },
      transitionDuration: {
        DEFAULT: "150ms",
        "150": "150ms",
      },
      transitionTimingFunction: {
        DEFAULT: "cubic-bezier(0, 0, 0.2, 1)",
        "ease-out": "cubic-bezier(0, 0, 0.2, 1)",
      },
      animation: {
        "cinema-fade": "cinemaFade 150ms cubic-bezier(0, 0, 0.2, 1) forwards",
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
