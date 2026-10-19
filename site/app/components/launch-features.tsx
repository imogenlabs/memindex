import { Link } from "react-router";

const FEATURES = [
  {
    title: "Pick up where you left off",
    body: "Save decisions, discoveries, fixes, and session summaries while you work. Recording integrations bring relevant context into later sessions.",
  },
  {
    title: "Find the reason, not just the words",
    body: "Search by meaning, follow the timeline around a match, and open the original notes when you need the detail.",
  },
  {
    title: "See what your agent remembers",
    body: "Browse sessions and notes in the local viewer. Keep work grouped by project, and merge projects when their history belongs together.",
  },
  {
    title: "Choose what stays",
    body: "Keep tagged private material and excluded projects out of memory. Delete a note or a whole project, and save an explicit note when something matters.",
  },
  {
    title: "Keep long sessions going",
    body: "Endless Mode carries Claude Code sessions through compaction with a written session record, so the work can continue with its history at hand. Available with the local worker.",
  },
  {
    title: "Bring your history with you",
    body: "Import existing memory or a MemIndex export, and export everything or one project to a file you can import again. Local Claude Code transcript replay and memory-file ingestion recover earlier work.",
  },
  {
    title: "Keep the next step in sight",
    body: "Track tasks and changing work state across sessions with the local worker. Your agent can return to the open work instead of rebuilding its to-do list.",
  },
  {
    title: "Ask a focused body of knowledge",
    body: "Build a knowledge agent from selected local notes and question that history. Code search and file outlines help your agent read the relevant parts of a project.",
  },
] as const;

export function LaunchFeatures() {
  return (
    <section id="features" className="container section-space launch-features" aria-labelledby="features-heading">
      <div className="section-intro-row">
        <h2 id="features-heading" className="section-heading">Features that keep<br />the work moving.</h2>
        <p className="lead">The decisions, the next steps, and the lessons behind the code. Keep them useful beyond a single conversation.</p>
      </div>
      <div className="feature-list">
        {FEATURES.map((feature) => (
          <article key={feature.title}>
            <h3>{feature.title}</h3>
            <p>{feature.body}</p>
          </article>
        ))}
      </div>
      <p className="agent-provider-note">Run memory on your machine, or choose <Link to="/hosting" className="text-link">paid hosting</Link> for server-side note-writing, shared memory across machines, customer separation, and nightly backups. <Link to="/docs" className="text-link">Read the setup guides</Link>.</p>
    </section>
  );
}
