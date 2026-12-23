"use client";

import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

type ShellState = {
  navOpen: boolean;
  setNavOpen: (open: boolean) => void;
  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
};
const ShellContext = createContext<ShellState | null>(null);

/** Holds whether the panel drawer is open (below wide the panel is a drawer), and whether the command menu is. */
export function ShellProvider({ children }: { children: ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const value = useMemo(() => ({ navOpen, setNavOpen, commandOpen, setCommandOpen }), [navOpen, commandOpen]);
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellState {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside <ShellProvider>");
  return ctx;
}
