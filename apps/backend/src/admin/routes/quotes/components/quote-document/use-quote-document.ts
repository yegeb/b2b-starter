import { useCallback, useEffect, useState } from "react";
import {
  DOCUMENT_POLL,
  interpretDocumentStatus,
  pollDelayMs,
  type QuoteDocumentStatusResult,
  type QuoteDocumentView,
} from "./document-state";

/**
 * Reads the state of the PDF from `statusUrl` and polls while it is
 * pending, within the bound of `DOCUMENT_POLL`. Each read stops after
 * `DOCUMENT_POLL.requestTimeoutMs`. A change of `resetKey`, for
 * example a new quote status after a send or a rejection, and `recheck`
 * start a new bounded poll. The hook stops its timer on unmount.
 */
export const useQuoteDocument = (
  statusUrl: string,
  credentials: RequestCredentials,
  resetKey: string
) => {
  const [view, setView] = useState<QuoteDocumentView>({ kind: "loading" });
  const [run, setRun] = useState(0);
  const recheck = useCallback(() => setRun((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;

    const read = async (): Promise<QuoteDocumentStatusResult> => {
      request = new AbortController();
      const timeout = setTimeout(
        () => request?.abort(),
        DOCUMENT_POLL.requestTimeoutMs
      );
      try {
        const response = await fetch(statusUrl, {
          credentials,
          cache: "no-store",
          headers: { accept: "application/json" },
          signal: request.signal,
        });
        const body = await response.json().catch(() => null);
        return interpretDocumentStatus(response.status, body);
      } catch {
        return { kind: "unavailable" };
      } finally {
        clearTimeout(timeout);
      }
    };

    const check = async (count: number, pendingRevision?: number) => {
      const result = await read();
      if (!active) {
        return;
      }
      // A failed read while the PDF is pending does not end the poll. The
      // next check of the same bound reads the state again.
      const revision =
        result.kind === "pending"
          ? result.revision
          : result.kind === "unavailable"
          ? pendingRevision
          : undefined;
      if (revision === undefined) {
        setView(result);
        return;
      }
      if (count >= DOCUMENT_POLL.checks) {
        setView({ kind: "stalled", revision });
        return;
      }
      setView({ kind: "pending", revision });
      timer = setTimeout(() => check(count + 1, revision), pollDelayMs(count));
    };

    void check(1);

    return () => {
      active = false;
      clearTimeout(timer);
      request?.abort();
    };
  }, [statusUrl, credentials, resetKey, run]);

  return { view, recheck };
};
