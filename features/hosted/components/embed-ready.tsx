"use client";

import { useEffect } from "react";
import { emitEmbed, watchDimensions } from "@/lib/embed/bridge";

/** Tells the embedding page that the frame is there and how tall it is (EMB-003, EMB-005), as the booking page itself does. */
export function EmbedReady() {
  useEffect(() => {
    emitEmbed("ready", {});
    return watchDimensions();
  }, []);
  return null;
}
