import { useEffect, useRef, useState } from "react";

const DURATION = 7200;
const notes = [
  {
    kind: "Fix",
    text: "Webhook idempotency check prevents duplicate charges.",
    compact: "No duplicate charges.",
    icon: "check",
  },
  {
    kind: "Decision",
    text: "Dropped the refund queue. It made the tests too slow.",
    compact: "Queue slowed tests.",
    icon: "branch",
  },
  {
    kind: "Next move",
    text: "Move refund tests off the shared database.",
    compact: "Isolate refund tests.",
    icon: "arrow",
  },
];

function NoteIcon({ kind }: { kind: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "check" ? (
        <path d="m5 10 3 3 7-7" />
      ) : kind === "branch" ? (
        <>
          <path d="M6 4v8a4 4 0 0 0 4 4h4M6 9h4a4 4 0 0 0 4-4" />
          <path d="m12 3 2 2 2-2m-4 11 2 2-2 2" />
        </>
      ) : (
        <path d="M4 10h12m-5-5 5 5-5 5" />
      )}
    </svg>
  );
}

export function HeroAnimation() {
  const figure = useRef<HTMLElement>(null);
  const elapsed = useRef(0);
  const [ready, setReady] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [visible, setVisible] = useState(false);
  const [tabVisible, setTabVisible] = useState(true);
  const [paused, setPaused] = useState(false);
  const [finished, setFinished] = useState(false);
  const [run, setRun] = useState(0);

  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => setReduced(media.matches);
    const visibility = () => setTabVisible(!document.hidden);
    preference();
    visibility();
    media.addEventListener("change", preference);
    document.addEventListener("visibilitychange", visibility);
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { threshold: 0.12 },
    );
    if (figure.current) observer.observe(figure.current);
    setReady(true);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", preference);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  const motion = ready && !reduced;
  const playing = motion && visible && tabVisible && !paused && !finished;

  useEffect(() => {
    if (!playing) return;
    const start = performance.now();
    const timer = window.setTimeout(
      () => setFinished(true),
      Math.max(0, DURATION - elapsed.current),
    );
    return () => {
      window.clearTimeout(timer);
      elapsed.current = Math.min(
        DURATION,
        elapsed.current + performance.now() - start,
      );
    };
  }, [playing, run]);

  function replay() {
    elapsed.current = 0;
    setFinished(false);
    setPaused(false);
    setRun((value) => value + 1);
  }

  return (
    <figure
      ref={figure}
      className="hero-film"
      data-motion={motion}
      data-playing={playing}
      aria-label="An illustrative workflow: MemIndex carries notes from earlier work into a new agent session"
    >
      <div className="memory-field" key={run}>
        <div className="memory-field-grid" aria-hidden="true" />
        <div className="memory-source-label">The work you did</div>
        <svg
          className="memory-connections"
          viewBox="0 0 1100 420"
          preserveAspectRatio="none"
          fill="none"
          aria-hidden="true"
        >
          <path
            className="memory-wire"
            d="M292 106C367 106 350 210 450 210M292 210H450M292 314C367 314 350 210 450 210M450 210H610"
          />
          <path
            className="memory-packet memory-packet-one memory-motion"
            pathLength="100"
            d="M292 106C367 106 350 210 450 210H610"
          />
          <path
            className="memory-packet memory-packet-two memory-motion"
            pathLength="100"
            d="M292 210H610"
          />
          <path
            className="memory-packet memory-packet-three memory-motion"
            pathLength="100"
            d="M292 314C367 314 350 210 450 210H610"
          />
        </svg>

        <ol className="memory-notes" aria-label="Notes from earlier sessions">
          {notes.map((note, index) => (
            <li
              className={`memory-note memory-note-${index + 1} memory-motion`}
              key={note.kind}
            >
              <div className="memory-note-heading">
                <span className="memory-note-icon">
                  <NoteIcon kind={note.icon} />
                </span>
                <span>{note.kind}</span>
                <svg
                  className="memory-note-corner"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path d="M4 4h8v8M4 12l8-8" />
                </svg>
              </div>
              <p>
                <span className="memory-note-full">{note.text}</span>
                <span className="memory-note-compact">{note.compact}</span>
              </p>
            </li>
          ))}
        </ol>

        <div className="memory-junction" aria-hidden="true">
          <span className="memory-junction-orbit memory-motion" />
          <span className="memory-junction-core memory-motion">
            <svg
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m16 7 11 6-11 6-11-6 11-6Z" />
              <path d="m5 18 11 6 11-6M5 23l11 6 11-6" />
            </svg>
          </span>
          <span className="memory-junction-label">MemIndex</span>
        </div>

        <div className="memory-session">
          <div className="memory-session-bar">
            <span className="memory-window-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>A new session</span>
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              aria-hidden="true"
            >
              <path d="M4 7V5a4 4 0 0 1 8 0v2M3 7h10v7H3z" />
            </svg>
          </div>
          <div className="memory-session-body">
            <div className="memory-client-label">
              <span>payments-api</span>
              <span>Claude Code / Codex</span>
            </div>
            <p className="memory-prompt">
              <span aria-hidden="true">›</span> Pick up the refunds work.
            </p>
            <div className="memory-recalled memory-motion">
              <div className="memory-recalled-heading">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d="m3 8 3 3 7-7" />
                </svg>
                Project memory, recalled
              </div>
              <ul>
                <li className="memory-recalled-one memory-motion">
                  Keep the webhook check.
                </li>
                <li className="memory-recalled-two memory-motion">
                  Refund queue: tests too slow.
                </li>
                <li className="memory-recalled-three memory-motion">
                  Next: isolate refund tests.
                </li>
              </ul>
            </div>
            <div className="memory-answer memory-motion">
              <span className="memory-agent-spark" aria-hidden="true">
                ✳
              </span>
              <p>I’ll give refund tests their own database.</p>
            </div>
          </div>
          <div className="memory-session-status">
            <span className="memory-status-dot" />
            <span>Ready with your context</span>
            <span className="memory-status-check memory-motion">
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <path d="m3 8 3 3 7-7" />
              </svg>
            </span>
          </div>
        </div>
      </div>
      <figcaption className="memory-film-caption">
        <span>
          <span className="memory-caption-dot" aria-hidden="true" />
          Past work. Present context.
        </span>
        <div className="memory-film-controls">
          <span className="memory-example-label">Illustrative example</span>
          <button
            className="memory-playback"
            type="button"
            hidden={!motion}
            onClick={finished ? replay : () => setPaused((value) => !value)}
            aria-label={
              finished
                ? "Replay product animation"
                : paused
                  ? "Play product animation"
                  : "Pause product animation"
            }
          >
            {finished ? (
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 8a6 6 0 1 1 1 7M4 3v5h5" />
              </svg>
            ) : paused ? (
              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="m7 4 9 6-9 6z" />
              </svg>
            ) : (
              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M6 5h3v10H6zm5 0h3v10h-3z" />
              </svg>
            )}
          </button>
        </div>
      </figcaption>
    </figure>
  );
}
