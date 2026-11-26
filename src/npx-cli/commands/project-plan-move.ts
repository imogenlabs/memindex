import { formatProjectMovePlan, parseProjectMoveArgs, planProjectMove } from '../../services/infrastructure/ProjectMovePlan.js';

try {
  const options = parseProjectMoveArgs(process.argv.slice(2));
  const report = planProjectMove(options);
  console.log(options.json ? JSON.stringify(report, null, 2) : formatProjectMovePlan(report));
} catch (error) {
  console.error(`Project move plan failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
