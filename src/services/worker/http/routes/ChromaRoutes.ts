
import express, { Request, Response } from 'express';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { ChromaMcpManager } from '../../../sync/ChromaMcpManager.js';
import { logger } from '../../../../utils/logger.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { isForeignBrowserRead, isOwnViewerOrigin } from './SettingsRoutes.js';

export class ChromaRoutes extends BaseRouteHandler {
  constructor(private readonly publicViewerUrl = '') {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/chroma/status', this.handleGetStatus.bind(this));
  }

  private handleGetStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // Read guard like the other worker reads: a foreign page must not read the
    // Chroma status, and `?deep=1` would otherwise let it trigger the upstream
    // semantic-search probe at will (an amplification vector).
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Chroma status is only available to the worker\'s own viewer' });
      return;
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const chromaEnabled = settings.MEMINDEX_CHROMA_ENABLED !== 'false';

    const deepRaw = req.query.deep;
    const deepEnabled =
      deepRaw !== undefined &&
      deepRaw !== 'false' &&
      deepRaw !== '0';

    if (!chromaEnabled) {
      res.json({
        status: 'disabled',
        connected: false,
        timestamp: new Date().toISOString(),
        details: 'Chroma is disabled via MEMINDEX_CHROMA_ENABLED=false',
        deep: deepEnabled
      });
      return;
    }

    const chromaMcp = ChromaMcpManager.getInstance();
    const isHealthy = await chromaMcp.isHealthy();
    const builtIn = chromaMcp.usesBuiltInSearch();
    const engine = builtIn ? 'built-in search' : 'chroma-mcp';

    if (!deepEnabled) {
      res.json({
        status: isHealthy ? 'healthy' : 'unhealthy',
        connected: isHealthy,
        timestamp: new Date().toISOString(),
        details: isHealthy ? `${engine} is responding to tool calls` : `${engine} health check failed`,
        deep: false
      });
      return;
    }

    const probe = await chromaMcp.probeSemanticSearch();
    const status = probe.ok ? 'healthy' : 'unhealthy';

    res.json({
      status,
      connected: isHealthy,
      timestamp: new Date().toISOString(),
      details: probe.ok
        ? (builtIn ? 'built-in search round-trip succeeded' : 'chroma-mcp semantic search round-trip succeeded')
        : `${engine} deep probe failed at stage '${probe.stage}'`,
      deep: true,
      probe
    });
  });
}
