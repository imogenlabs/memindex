import { AGENT_MARKS } from "@/lib/agent-marks";

export function AgentName({ name }: { name: string }) {
  const paths = AGENT_MARKS[name];
  return (
    <>
      {paths ? (
        <svg className="agent-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {paths.map((d) => <path key={d} d={d} />)}
        </svg>
      ) : (
        <span className="agent-mark agent-letter" aria-hidden="true">{name[0]}</span>
      )}
      <span>{name}</span>
    </>
  );
}
