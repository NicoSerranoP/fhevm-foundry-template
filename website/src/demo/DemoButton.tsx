import { useDemo } from "./context";

/** The hero's call to action: opens the demo's intro, or the running demo */
export function DemoButton() {
  const demo = useDemo();
  if (!demo) return null;
  const running = !!demo.session;
  return (
    <div className="demo-cta">
      <button
        className="btn btn-primary"
        data-demo-open
        onClick={() => (running ? demo.setPanelOpen(true) : demo.openIntro())}
      >
        {running ? "Show the running demo" : "Run the live demo"}
      </button>
      {running && <span className="hint">A demo run is under way in this browser.</span>}
    </div>
  );
}
