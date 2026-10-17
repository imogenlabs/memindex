import { useId, useState } from "react";

const COMMAND = "curl -fsSL https://memindex.ai/install | bash";

export function InstallCommand() {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  const statusId = useId();

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(COMMAND);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return (
    <div className="install-command">
      <p className="install-command-label">One line. A longer memory.</p>
      <div className="install-command-shell">
        <code tabIndex={0} aria-label="MemIndex install command">
          {COMMAND}
        </code>
        <button
          type="button"
          onClick={copyCommand}
          aria-describedby={statusId}
        >
          {status === "copied" ? "Copied" : "Copy command"}
        </button>
      </div>
      <p id={statusId} className="install-command-status" role="status">
        {status === "copied"
          ? "Copied. Paste it into your terminal to install MemIndex."
          : status === "manual"
            ? "Copy is unavailable here. Select the command above and copy it into your terminal."
            : "Paste this command into your terminal to install MemIndex."}
      </p>
    </div>
  );
}
