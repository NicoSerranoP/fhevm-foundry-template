import { useDemo } from "./context";

/** In the header while a demo runs: says the app is showing the throwaway account, or offers to switch back to it */
export function DemoBadge() {
  const demo = useDemo();
  if (!demo?.session) return null;
  const { snap } = demo;
  if (snap.connected)
    return (
      <button className="chip demo-badge" onClick={() => demo.setPanelOpen(true)} title="The app shows the demo's throwaway account">
        <span className="dot" /> Demo account
      </button>
    );
  return (
    <button className="chip chip-warn demo-badge" onClick={() => void demo.switchBack()} title="A demo is running for another account">
      Demo paused · switch back
    </button>
  );
}
