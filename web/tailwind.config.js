import colors from "tailwindcss/colors";

/**
 * Two named scales carry the identity (see DESIGN.md):
 * - brand: the violet of the logo, for actions, focus and the current state.
 * - ink: neutrals with a faint violet cast, so surfaces and text belong to the same family.
 *   Same lightness steps as Tailwind's slate, so contrast is unchanged.
 */
/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      keyframes: {
        // The brand wave slides by one copy of itself (see Wave.tsx)
        wave: { to: { transform: "translateX(-50%)" } },
      },
      animation: {
        wave: "wave 2.4s linear infinite",
      },
      colors: {
        brand: colors.violet,
        ink: {
          50: "#faf9fc",
          100: "#f4f4f8",
          200: "#e7e6ee",
          300: "#d4d2de",
          400: "#a29fb3",
          500: "#737086",
          600: "#545165",
          700: "#403d51",
          800: "#292637",
          900: "#181526",
          950: "#080513",
        },
      },
    },
  },
  plugins: [],
};
