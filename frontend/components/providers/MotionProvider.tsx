"use client";

import { ReactNode } from "react";
import { MotionConfig } from "framer-motion";

/**
 * Single global motion policy: every Framer animation in the app
 * (auth choreography, skeleton breathing, image crossfades) honors the
 * OS reduced-motion setting. Opacity-only loaders stay calm regardless.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
