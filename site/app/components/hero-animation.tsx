import { useEffect, useRef, useState } from "react";

const NOTES = [
  "Duplicate charges came from a missing check on the payment webhook. Fixed and tested.",
  "Tried moving refunds to a queue. Dropped it: the tests got too slow.",
  "Move the refund tests off the shared database.",
];
const QUERY = "why did we drop the refund queue?";

// The first four seconds are the poster frame. Notes animate only after a new session.
function frameAt(elapsed: number) {
  const scene = elapsed < 4000 ? 2 : elapsed < 9000 ? 3 : elapsed < 10200 ? 1 : 2;
  return {
    scene,
    queryCount: Math.max(0, Math.min(QUERY.length, Math.floor((elapsed - 4000) / 2000 * QUERY.length))),
    resultShown: elapsed >= 6400,
    noteCount: elapsed < 9000 ? 3 : elapsed < 10200 ? 0 : Math.min(3, 1 + Math.floor((elapsed - 10200) / 600)),
  };
}

export function HeroAnimation() {
  const figure = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [visible, setVisible] = useState(false);
  const [tabVisible, setTabVisible] = useState(true);
  const [paused, setPaused] = useState(false);
  const elapsed = useRef(0);
  const [frame, setFrame] = useState(frameAt(0));

  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => setReduced(media.matches);
    const visibility = () => setTabVisible(!document.hidden);
    preference();
    visibility();
    media.addEventListener("change", preference);
    document.addEventListener("visibilitychange", visibility);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    if (figure.current) observer.observe(figure.current);
    setReady(true);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", preference);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  const playing = ready && !reduced && visible && tabVisible && !paused;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let request: number;
    let previous = frameAt(elapsed.current);
    const tick = (now: number) => {
      elapsed.current = (elapsed.current + now - last) % 14000;
      last = now;
      const next = frameAt(elapsed.current);
      if (next.scene !== previous.scene || next.queryCount !== previous.queryCount ||
          next.resultShown !== previous.resultShown || next.noteCount !== previous.noteCount) {
        setFrame(next);
        previous = next;
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [playing]);

  const staticView = !ready || reduced;
  const scene = staticView ? 2 : frame.scene;
  const noteCount = staticView ? 3 : frame.noteCount;

  return (
    <figure ref={figure} className="hero-animation" data-scene={scene} data-playing={playing} aria-label="How MemIndex remembers a project">
      <div className="animation-topline"><span>payments-api</span><span>Illustrative example</span></div>
      <div className="animation-stage">
        <div className="animation-scene animation-empty" aria-hidden={scene !== 1}>
          <div className="animation-windowbar"><span className="window-lights" aria-hidden="true"><i /><i /><i /></span>New session — payments-api</div>
          <div className="animation-terminal"><span className="animation-prompt" aria-hidden="true">›</span><span>Opening a new session…</span><span className="animation-cursor" aria-hidden="true" /></div>
        </div>
        <div className="animation-scene animation-notes" aria-hidden={scene !== 2}>
          <div className="animation-windowbar"><span className="animation-memory-dot" />Project memory</div>
          <ol className="animation-note-list">
            {NOTES.map((note, i) => (
              <li key={note} className={i < noteCount ? "is-revealed" : ""}>
                <span className="animation-note-kind">{["Fixed", "Decided", "Next"][i]}</span>
                <p>{note}</p>
              </li>
            ))}
          </ol>
          <div className="animation-notes-foot"><span className="animation-memory-dot" />The useful parts, kept.</div>
        </div>
        <div className="animation-scene animation-search" aria-hidden={scene !== 3}>
          <div className="animation-windowbar">Search project memory</div>
          <div className="animation-search-body">
            <div className="animation-query"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg><p>{QUERY.slice(0, frame.queryCount)}<span className="typing-rest">{QUERY.slice(frame.queryCount)}</span></p></div>
            <div className={"animation-result" + (frame.resultShown ? " is-revealed" : "")}>
              <div><span>Decision</span><span>3 weeks ago</span></div>
              <h3>Keep the direct refund path</h3>
              <p>Tried moving refunds to a queue. Dropped it: <mark>the tests got too slow.</mark></p>
            </div>
          </div>
        </div>

      </div>
      <figcaption className="animation-caption">
        <div className="animation-caption-text">
          <p aria-hidden={scene !== 1}>Your agent starts every session from zero.</p>
          <p aria-hidden={scene !== 2}>MemIndex brings back what happened last time.</p>
          <p aria-hidden={scene !== 3}>Ask by meaning. Get the reason, not just the line of code.</p>
        </div>
        <button className="animation-toggle" hidden={!ready || reduced} aria-label={paused ? "Play product animation" : "Pause product animation"} onClick={() => setPaused(value => !value)}>
          {paused ? <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z" /></svg> : <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h3v12H6zm5 0h3v12h-3z" /></svg>}
        </button>
      </figcaption>
      <div className="animation-progress" aria-hidden="true">{[2, 3, 1].map(n => <span key={n} className={scene === n ? "is-current" : ""} />)}</div>
    </figure>
  );
}
