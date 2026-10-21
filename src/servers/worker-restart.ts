import { isConnectionRefusedError } from '../shared/connection-errors.js';

export async function withWorkerRestartOnRefusedConnection<T>(
  sendRequest: () => Promise<T>,
  startWorker: () => Promise<boolean>,
): Promise<T> {
  try {
    return await sendRequest();
  } catch (error: unknown) {
    if (!isConnectionRefusedError(error)) throw error;
    if (!(await startWorker())) throw error;
    return await sendRequest();
  }
}
