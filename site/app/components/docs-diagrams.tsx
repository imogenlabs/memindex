import { useEffect, useState } from "react";
import "../docs-diagrams.css";

export function RememberDiagram() {
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      setReducedMotion(preference.matches);
      setPlaying(!preference.matches);
    };
    update();
    setReady(true);
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  return (
    <figure className="docs-remember" data-playing={playing && !reducedMotion}>
      <figcaption className="docs-diagram-heading">
        <span>One decision. A useful head start.</span>
        <button
          className="docs-motion-button"
          type="button"
          disabled={!ready || reducedMotion}
          onClick={() => setPlaying((value) => !value)}
          aria-label={
            playing ? "Pause memory animation" : "Play memory animation"
          }
        >
          <span aria-hidden="true">{playing ? "Ⅱ" : "▷"}</span>
          {reducedMotion ? "Motion reduced" : playing ? "Pause" : "Play"}
        </button>
      </figcaption>
      <ol className="docs-memory-stages">
        <li className="docs-memory-stage docs-session-stage">
          <div className="docs-stage-art docs-session-art" aria-hidden="true">
            <svg viewBox="0 0 220 156" fill="none">
              <path
                className="docs-art-orbit"
                d="M19 86C19 35 57 14 110 14s91 21 91 72"
              />
              <path
                className="docs-art-surface"
                d="M39 36h142a10 10 0 0 1 10 10v81a10 10 0 0 1-10 10H62l-23 13V46a10 10 0 0 1 10-10Z"
              />
              <path className="docs-art-rule" d="M40 61h150" />
              <circle className="docs-art-accent" cx="56" cy="49" r="3" />
              <circle className="docs-art-muted" cx="68" cy="49" r="3" />
              <path
                className="docs-session-line"
                d="M58 81h91m-91 15h112m-112 15h65"
              />
              <path
                className="docs-art-peach docs-signal"
                d="M146 108h27v8h-27z"
              />
            </svg>
          </div>
          <span className="docs-stage-time">During a session</span>
          <h3>You make a choice</h3>
          <p>“Keep the smaller image. It loads faster.”</p>
        </li>
        <li className="docs-memory-stage docs-note-stage">
          <div className="docs-stage-art docs-note-art" aria-hidden="true">
            <svg viewBox="0 0 220 156" fill="none">
              <path
                className="docs-art-orbit"
                d="M22 93c0-49 39-76 88-76s88 27 88 76"
              />
              <path className="docs-art-layer" d="m59 41 113-8 8 104-113 8z" />
              <path
                className="docs-art-surface"
                d="m48 30 112 8-7 105-113-8z"
              />
              <path className="docs-note-paper" d="M57 24h104v111H57z" />
              <path className="docs-note-crease" d="M139 24v21h22" />
              <path
                className="docs-note-ink"
                d="M74 61h48M74 77h68M74 93h58M74 109h36"
              />
              <circle
                className="docs-art-accent docs-signal"
                cx="161"
                cy="120"
                r="13"
              />
              <path className="docs-note-tick" d="m155 120 4 4 8-9" />
            </svg>
          </div>
          <span className="docs-stage-time">Saved as memory</span>
          <h3>The reason stays</h3>
          <p>MemIndex turns activity into a short note.</p>
        </li>
        <li className="docs-memory-stage docs-recall-stage">
          <div className="docs-stage-art docs-recall-art" aria-hidden="true">
            <svg viewBox="0 0 220 156" fill="none">
              <path
                className="docs-art-orbit"
                d="M19 86C19 35 57 14 110 14s91 21 91 72"
              />
              <path
                className="docs-recall-window"
                d="M39 36h142a10 10 0 0 1 10 10v81a10 10 0 0 1-10 10H49a10 10 0 0 1-10-10V46a10 10 0 0 1 10-10Z"
              />
              <path className="docs-recall-rule" d="M40 61h150" />
              <path className="docs-recall-line" d="M57 48h46m-46 33h108" />
              <path
                className="docs-recall-note docs-signal"
                d="M54 96h121v25H54z"
              />
              <path className="docs-recall-note-ink" d="M64 108h99" />
            </svg>
          </div>
          <span className="docs-stage-time">The next day</span>
          <h3>Your agent recalls it</h3>
          <p>“We chose the smaller image for speed.”</p>
        </li>
      </ol>
      <p className="docs-diagram-footnote">
        An example. Capture and recall depend on your agent’s integration.
      </p>
    </figure>
  );
}

type Part =
  "agent" | "capture" | "memory store" | "search" | "viewer" | "team server";

function PartShape({ name, x, y }: { name: Part; x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      {name === "agent" ? (
        <>
          <circle className="docs-part-soft" r="34" />
          <path className="docs-part-blue" d="M-16-8h32M-16 1H8M-16 10h22" />
        </>
      ) : name === "capture" ? (
        <>
          <path
            className="docs-part-soft"
            d="M-31-29h14L9 0l-26 29h-14L-5 0z"
          />
          <path className="docs-part-blue" d="m4-25 23 25L4 25M-14 0h40" />
        </>
      ) : name === "memory store" || name === "team server" ? (
        <>
          <path className="docs-part-layer" d="m-35 10 35-17 35 17-35 18z" />
          <path className="docs-part-surface" d="m-35 0 35-17L35 0 0 18z" />
          <path
            className={
              name === "team server" ? "docs-part-soft" : "docs-part-peach"
            }
            d="m-35-11 35-17 35 17L0 7z"
          />
        </>
      ) : name === "search" ? (
        <>
          <circle className="docs-part-soft" r="34" />
          <path className="docs-part-blue" d="M-19-10h38M-19 0h25M-19 10h32" />
          <circle className="docs-part-dot" cx="26" cy="16" r="7" />
        </>
      ) : (
        <>
          <path className="docs-part-layer" d="M-30-21h60v48h-60z" />
          <path className="docs-part-surface" d="M-35-27h60v48h-60z" />
          <path
            className="docs-part-blue"
            d="M-24-13h37M-24-2h15m7 0h15M-24 9h37"
          />
        </>
      )}
      <text className="docs-part-label" y="58" textAnchor="middle">
        {name}
      </text>
    </g>
  );
}

export function ArchitectureDiagram() {
  return (
    <figure className="docs-architecture">
      <figcaption>Choose where memory lives</figcaption>
      <div className="docs-architecture-local">
        <h3>On your computer</h3>
        <svg
          className="docs-architecture-wide"
          viewBox="0 0 680 300"
          role="img"
          aria-label="Local architecture: agent sends activity through capture to the memory store. Search returns memory to the agent. The viewer reads the memory store."
        >
          <g className="docs-architecture-thread">
            <path d="M114 105h66m75 0h68m74 0h69" />
            <path d="M500 141v57c0 22-18 40-40 40H120c-22 0-40-18-40-40v-57" />
            <path d="M360 141v35c0 10 8 16 18 16h199" />
          </g>
          <g className="docs-architecture-arrow">
            <path d="M173 101l7 4-7 4M316 101l7 4-7 4M459 101l7 4-7 4M76 148l4-7 4 7M570 188l7 4-7 4" />
          </g>
          <PartShape name="agent" x={80} y={105} />
          <PartShape name="capture" x={217} y={105} />
          <PartShape name="memory store" x={360} y={105} />
          <PartShape name="search" x={500} y={105} />
          <PartShape name="viewer" x={612} y={196} />
        </svg>
        <svg
          className="docs-architecture-narrow"
          viewBox="0 0 300 465"
          role="img"
          aria-label="Local architecture: agent sends activity through capture to the memory store. Search returns memory to the agent. The viewer reads the memory store."
        >
          <g className="docs-architecture-thread">
            <path d="M115 73v7m0 30v21m0 58v11m0 34v29m35 28h56c18 0 27 11 27 27" />
            <path d="M80 308c-35 37-35 81 1 81m68 0h100c25 0 37-16 37-39V70c0-20-15-31-33-31H149" />
          </g>
          <PartShape name="agent" x={115} y={39} />
          <PartShape name="capture" x={115} y={160} />
          <PartShape name="memory store" x={115} y={291} />
          <PartShape name="search" x={115} y={389} />
          <PartShape name="viewer" x={233} y={344} />
        </svg>
      </div>
      <div className="docs-architecture-team">
        <h3>With a team server</h3>
        <svg
          className="docs-architecture-wide"
          viewBox="0 0 600 170"
          role="img"
          aria-label="Separate server option: supported agents send activity through capture to a team server. Search reads that server."
        >
          <path
            className="docs-architecture-thread"
            d="M92 64h87m66 0h87m71 0h84"
          />
          <PartShape name="agent" x={58} y={64} />
          <PartShape name="capture" x={213} y={64} />
          <PartShape name="team server" x={368} y={64} />
          <PartShape name="search" x={522} y={64} />
        </svg>
        <svg
          className="docs-architecture-narrow"
          viewBox="0 0 300 320"
          role="img"
          aria-label="Separate server option: supported agents send activity through capture to a team server. Search reads that server."
        >
          <path
            className="docs-architecture-thread"
            d="M97 48h101m66 0h20v94c0 20-19 36-43 36H97"
          />
          <PartShape name="agent" x={62} y={48} />
          <PartShape name="capture" x={235} y={48} />
          <PartShape name="team server" x={62} y={178} />
          <PartShape name="search" x={235} y={240} />
          <path
            className="docs-architecture-thread"
            d="M97 178h71c24 0 35 13 35 31v31"
          />
        </svg>
      </div>
      <p className="docs-diagram-footnote">
        The server is a separate setup for supported integrations. It keeps
        memory centrally.
      </p>
    </figure>
  );
}
