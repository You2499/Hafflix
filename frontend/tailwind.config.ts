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
        // Hafflix dark-only hierarchy — opaque, flat, no gradients
        obsidian: "#0F0F0F",
        surface: "#181818",
        card: {
          DEFAULT: "#181818",
          hover: "#222222",
          foreground: "#FFFFFF",
        },
        architectural: {
          subtle: "#222222",
          hover: "#333333",
        },
        text: {
          primary: "#FFFFFF",
          secondary: "#A8A8A8",
          tertiary: "#888888",
        },
        status: {
          pending: {
            DEFAULT: "#888888",
            bg: "rgba(136, 136, 136, 0.12)",
            border: "rgba(136, 136, 136, 0.30)",
            text: "#888888",
          },
          active: {
            DEFAULT: "#E50914",
            light: "#F40612",
            bg: "rgba(229, 9, 20, 0.12)",
            border: "rgba(229, 9, 20, 0.40)",
            text: "#FF5C5C",
          },
          completed: {
            DEFAULT: "#33D17A",
            light: "#33D17A",
            bg: "rgba(51, 209, 122, 0.12)",
            border: "rgba(51, 209, 122, 0.35)",
            text: "#33D17A",
          },
          failed: {
            DEFAULT: "#FF4D4D",
            light: "#FF5C5C",
            bg: "rgba(255, 77, 77, 0.12)",
            border: "rgba(255, 77, 77, 0.40)",
            text: "#FF5C5C",
          },
          success: "#33D17A",
          error: "#FF4D4D",
          running: "#E50914",
        },
        cinema: {
          black: "#0F0F0F",
          surface: "#181818",
          elevated: "#222222",
          border: "#222222",
          muted: "#A8A8A8",
          white: "#FFFFFF",
        },
        border: "#222222",
        input: "#333333",
        ring: "#FFFFFF",
        background: "#0F0F0F",
        foreground: "#FFFFFF",
        primary: {
          DEFAULT: "#FFFFFF",
          foreground: "#0F0F0F",
        },
        secondary: {
          DEFAULT: "#222222",
          foreground: "#FFFFFF",
        },
        destructive: {
          DEFAULT: "#FF4D4D",
          foreground: "#FFFFFF",
        },
        muted: {
          DEFAULT: "#181818",
          foreground: "#A8A8A8",
        },
        hx: {
          canvas: "#0F0F0F",
          deep: "#000000",
          card: "#181818",
          elevated: "#222222",
          strong: "#2A2A2A",
          line: "#222222",
          lineSoft: "#1A1A1A",
          lineStrong: "#333333",
          accent: "#E50914",
          accentHover: "#F40612",
          accentPressed: "#B20710",
        },
        sr: {
          ink: {
            DEFAULT: "#0F0F0F",
            well: "#0F0F0F",
            raised: "#181818",
            sunken: "#000000",
          },
          line: {
            DEFAULT: "#222222",
            hover: "#333333",
          },
          signal: {
            DEFAULT: "#E50914",
            hover: "#F40612",
          },
        },
      },
      fontFamily: {
        sans: [
          "var(--font-inter)",
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "SF Pro Text",
          "system-ui",
          "sans-serif",
        ],
        mono: [
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Consolas",
          "monospace",
        ],
        terminal: [
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Consolas",
          "monospace",
        ],
      },
      fontSize: {
        "display-lg": ["48px", { lineHeight: "1.05", letterSpacing: "-0.02em", fontWeight: "600" }],
        "display-md": ["40px", { lineHeight: "1.08", letterSpacing: "-0.02em", fontWeight: "600" }],
        "display-sm": ["32px", { lineHeight: "1.12", letterSpacing: "-0.015em", fontWeight: "600" }],
        section: ["28px", { lineHeight: "1.15", letterSpacing: "-0.01em", fontWeight: "600" }],
        "title-lg": ["22px", { lineHeight: "1.25", fontWeight: "600" }],
        "title-md": ["18px", { lineHeight: "1.35", fontWeight: "600" }],
        "title-sm": ["16px", { lineHeight: "1.4", fontWeight: "600" }],
        "body-lg": ["15px", { lineHeight: "1.55", fontWeight: "400" }],
        "body-md": ["14px", { lineHeight: "1.5", fontWeight: "400" }],
        "body-sm": ["13px", { lineHeight: "1.45", fontWeight: "400" }],
        caption: ["12px", { lineHeight: "1.4", fontWeight: "500" }],
        "caption-uppercase": ["11px", { lineHeight: "1.4", letterSpacing: "0.08em", fontWeight: "600" }],
        micro: ["10px", { lineHeight: "1.3", letterSpacing: "0.06em", fontWeight: "700" }],
        "button-lg": ["14px", { lineHeight: "1", fontWeight: "600" }],
        "button-sm": ["13px", { lineHeight: "1", fontWeight: "600" }],
        terminal: ["13px", { lineHeight: "1.5", fontWeight: "400" }],
        "terminal-sm": ["12px", { lineHeight: "1.5", fontWeight: "400" }],
      },
      letterSpacing: {
        "display-tight": "-0.02em",
        display: "-0.015em",
      },
      zIndex: {
        "sr-chrome": "30",
        "sr-dim": "40",
        "sr-dialog": "70",
      },
      borderRadius: {
        DEFAULT: "8px",
        sm: "6px",
        md: "8px",
        lg: "12px",
        xl: "16px",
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
