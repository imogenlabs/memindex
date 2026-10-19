import { Link } from "react-router";
import { AgentName } from "@/components/agent-name";
import { AGENT_INTEGRATIONS } from "@/lib/integrations";

export function SupportedAgents() {
  return (
    <section id="supported-agents" className="container section-space supported-agents" aria-labelledby="supported-agents-heading">
      <div className="section-intro-row">
        <h2 id="supported-agents-heading" className="section-heading">Supported agents.<br />One place to remember.</h2>
        <p className="lead">Choose the tool that suits the work. See exactly how each connection uses your memory.</p>
      </div>
      <div className="agent-groups">
        <div>
          <h3>Record your work and recall it later</h3>
          <p>Hooks, plugins, or conversation watchers save context as you work. Each guide explains what its agent records.</p>
          <ul className="launch-agents" aria-label="Agents with recording integrations">
            {AGENT_INTEGRATIONS.filter((agent) => agent.kind !== "search").map((agent) => (
              <li key={agent.id}>
                <Link className="agent-chip" to={`/docs/integration-${agent.guide}`}><AgentName name={agent.name} /></Link>
              </li>
            ))}
          </ul>
          <p className="small-note">OMP is Oh My Pi. Pi always supports manual recall; automatic recording needs a compatible Pi release and worker. <Link to="/docs/integration-pi" className="text-link">Check Pi compatibility</Link>.</p>
        </div>
        <div>
          <h3>Search the memory you already have</h3>
          <p>These MCP connections retrieve saved notes. They do not automatically record conversations.</p>
          <ul className="launch-agents" aria-label="Agents with search-only integrations">
            {AGENT_INTEGRATIONS.filter((agent) => agent.kind === "search").map((agent) => (
              <li key={agent.id}>
                <Link className="agent-chip" to={`/docs/integration-${agent.guide}`}><AgentName name={agent.name} /></Link>
              </li>
            ))}
            <li><Link className="agent-chip" to="/docs/integration-claude-desktop"><AgentName name="Claude Desktop" /></Link></li>
          </ul>
          <p className="small-note">Other MCP clients can connect to search, too. Follow their connection settings.</p>
        </div>
      </div>
      <p className="agent-provider-note"><strong>Using Gemini to write notes?</strong> Gemini is a supported note-writing provider. It is separate from the agent integrations above.</p>
    </section>
  );
}
