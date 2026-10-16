import { useState } from "react";

export function Arrow() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M4 10h12m-5-5 5 5-5 5" />
    </svg>
  );
}

const SEARCHES = [
  {
    query: "Why did we drop the refund queue?",
    kind: "Decision",
    title: "Keep the direct refund path",
    text: "Moving refunds to a queue made the tests too slow. We kept the direct path.",
    detail: "The reason behind the change, ready for the next session.",
  },
  {
    query: "What caused the duplicate charges?",
    kind: "Fix",
    title: "Check the payment webhook",
    text: "Duplicate charges came from a missing check on the payment webhook. Added the check and tested it.",
    detail: "The fix and its cause, without rereading the whole conversation.",
  },
  {
    query: "What should we work on next?",
    kind: "Next step",
    title: "Give refund tests their own database",
    text: "Move refund tests off the shared database before changing the refund handler again.",
    detail: "A useful starting point for the work ahead.",
  },
];

export function MemorySearch() {
  const [selected, setSelected] = useState(0);
  const result = SEARCHES[selected];
  return (
    <figure className="search-demo">
      <figcaption>
        <span>Search project memory</span>
        <span>Example</span>
      </figcaption>
      <div className="search-query">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="6" />
          <path d="m15 15 5 5" />
        </svg>
        <p>{result.query}</p>
      </div>
      <div className="search-result" aria-live="polite" aria-atomic="true">
        <span className="result-kind">{result.kind}</span>
        <h3>{result.title}</h3>
        <p>{result.text}</p>
        <div className="result-context">{result.detail}</div>
      </div>
      <div className="query-options" aria-label="Try an example search">
        {SEARCHES.map((item, i) => (
          <button
            key={item.kind}
            onClick={() => setSelected(i)}
            aria-pressed={selected === i}
          >
            {["A decision", "A fix", "A next step"][i]}
          </button>
        ))}
      </div>
    </figure>
  );
}
