import { useState, useEffect, useRef, useCallback } from 'react';
import { Observation, Summary, UserPrompt, StreamEvent, FeedItemType } from '../types';
import { API_ENDPOINTS } from '../constants/api';
import { TIMING } from '../constants/timing';
import { openEventStream } from '../utils/event-stream';
import { itemDeletedTarget } from '../utils/feed-deletion';
import { removeSessionRows, sessionDeletedTarget, sessionRefOf, type SessionRef } from '../utils/sessions';

export interface LiveSessionItem {
  session: SessionRef;
  project: string;
  createdAtEpoch: number;
}

export interface StreamHandlers {
  onItemDeleted: (itemType: FeedItemType, id: number) => void;
  onSessionDeleted: (session: SessionRef) => void;
  onLiveItem: (item: LiveSessionItem) => void;
}

export function useSSE(handlers: StreamHandlers) {
  const [observations, setObservations] = useState<Observation[]>([]);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [prompts, setPrompts] = useState<UserPrompt[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [queueDepth, setQueueDepth] = useState(0);
  const streamRef = useRef<{ close: () => void } | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | undefined>(undefined);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const removeLiveItem = useCallback((itemType: FeedItemType, id: number) => {
    if (itemType === 'observation') {
      setObservations(prev => prev.filter(o => o.id !== id));
    } else if (itemType === 'summary') {
      setSummaries(prev => prev.filter(s => s.id !== id));
    } else {
      setPrompts(prev => prev.filter(p => p.id !== id));
    }
  }, []);

  const removeLiveSession = useCallback((session: SessionRef) => {
    setObservations(prev => removeSessionRows(prev, session).rows);
    setSummaries(prev => removeSessionRows(prev, session).rows);
    setPrompts(prev => removeSessionRows(prev, session).rows);
  }, []);

  const addProjectIfNew = (project: string) => {
    setProjects(prev => prev.includes(project) ? prev : [...prev, project]);
  };

  const reportLiveItem = (row: { content_session_id?: string | null; session_id?: string | null; platform_source?: string | null; project: string; created_at_epoch: number }) => {
    const session = sessionRefOf(row);
    if (session) handlersRef.current.onLiveItem({ session, project: row.project, createdAtEpoch: row.created_at_epoch });
  };

  useEffect(() => {
    let closed = false;
    let processingVersion = 0;
    let statusRequest: AbortController | null = null;
    let statusTimeout: ReturnType<typeof setTimeout> | undefined;

    const refreshProcessingStatus = async () => {
      if (closed || document.visibilityState === 'hidden' || statusRequest) return;
      const controller = new AbortController();
      statusRequest = controller;
      const version = processingVersion;
      // Finish a hung read before the next visible refresh can begin.
      const timeout = setTimeout(() => controller.abort(), 10_000);
      statusTimeout = timeout;
      try {
        const response = await fetch('/api/processing-status', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) return;
        const status = await response.json();
        if (!closed && !controller.signal.aborted && version === processingVersion
          && typeof status.isProcessing === 'boolean' && Number.isSafeInteger(status.queueDepth) && status.queueDepth >= 0) {
          setIsProcessing(status.isProcessing);
          setQueueDepth(status.queueDepth);
        }
      } catch {
        // Keep the last known status while the worker is unavailable.
      } finally {
        clearTimeout(timeout);
        if (statusRequest === controller) {
          statusRequest = null;
          statusTimeout = undefined;
        }
      }
    };

    const connect = () => {
      streamRef.current?.close();

      const handleMessage = (raw: string) => {
        let data: StreamEvent;
        try {
          data = JSON.parse(raw);
        } catch {
          return;
        }

        switch (data.type) {
          case 'initial_load':
            console.log('[SSE] Initial load:', {
              projects: data.projects?.length || 0
            });
            setProjects(data.projects || []);
            break;

          case 'new_observation':
            if (data.observation) {
              console.log('[SSE] New observation:', data.observation.id);
              addProjectIfNew(data.observation.project);
              reportLiveItem(data.observation);
              setObservations(prev => [data.observation!, ...prev]);
            }
            break;

          case 'new_summary':
            if (data.summary) {
              console.log('[SSE] New summary:', data.summary.id);
              addProjectIfNew(data.summary.project);
              reportLiveItem(data.summary);
              setSummaries(prev => [data.summary!, ...prev]);
            }
            break;

          case 'new_prompt':
            if (data.prompt) {
              console.log('[SSE] New prompt:', data.prompt.id);
              addProjectIfNew(data.prompt.project);
              reportLiveItem(data.prompt);
              setPrompts(prev => [data.prompt!, ...prev]);
            }
            break;

          case 'item_deleted': {
            const target = itemDeletedTarget(data);
            if (target) handlersRef.current.onItemDeleted(target.itemType, target.id);
            break;
          }

          case 'session_deleted': {
            const session = sessionDeletedTarget(data);
            if (session) handlersRef.current.onSessionDeleted(session);
            break;
          }

          case 'processing_status':
            if (typeof data.isProcessing === 'boolean') {
              processingVersion++;
              console.log('[SSE] Processing status:', data.isProcessing, 'Queue depth:', data.queueDepth);
              setIsProcessing(data.isProcessing);
              setQueueDepth(data.queueDepth || 0);
            }
            break;
        }
      };

      streamRef.current = openEventStream(API_ENDPOINTS.STREAM, {
        onOpen: () => {
          console.log('[SSE] Connected');
          void refreshProcessingStatus();
          if (reconnectTimeoutRef.current) {
            clearTimeout(reconnectTimeoutRef.current);
          }
        },
        onMessage: handleMessage,
        onRefused: () => console.error('[SSE] The worker refused the live stream; not retrying'),
        onError: () => {
          console.error('[SSE] Connection error');
          streamRef.current?.close();
          void refreshProcessingStatus();
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = undefined;
            console.log('[SSE] Attempting to reconnect...');
            connect();
          }, TIMING.SSE_RECONNECT_DELAY_MS);
        },
      });
    };

    connect();
    void refreshProcessingStatus();
    const statusInterval = setInterval(() => void refreshProcessingStatus(), 15_000);
    window.addEventListener('focus', refreshProcessingStatus);
    document.addEventListener('visibilitychange', refreshProcessingStatus);

    return () => {
      closed = true;
      clearInterval(statusInterval);
      clearTimeout(statusTimeout);
      statusRequest?.abort();
      window.removeEventListener('focus', refreshProcessingStatus);
      document.removeEventListener('visibilitychange', refreshProcessingStatus);
      streamRef.current?.close();
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
    };
  }, []);

  return {
    observations,
    summaries,
    prompts,
    projects,
    isProcessing,
    queueDepth,
    removeLiveItem,
    removeLiveSession
  };
}
