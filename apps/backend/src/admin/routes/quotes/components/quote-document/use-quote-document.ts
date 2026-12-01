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
 * pending, within the bound of `DOCUMENT_POLL`. A change of `resetKey`, for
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

    const read = async (): Promise<QuoteDocumentStatusResult> => {
      try {
        const response = await fetch(statusUrl, {
          credentials,
          cache: "no-store",
          headers: { accept: "application/json" },
        });
        const body = await response.json().catch(() => null);
        return interpretDocumentStatus(response.status, body);
      } catch {
        return { kind: "unavailable" };
      }
    };

    const check = async (count: number) => {
      const result = await read();
      if (!active) {
        return;
      }
      if (result.kind !== "pending") {
        setView(result);
        return;
      }
      if (count >= DOCUMENT_POLL.checks) {
        setView({ kind: "stalled", revision: result.revision });
        return;
      }
      setView(result);
      timer = setTimeout(() => check(count + 1), pollDelayMs(count));
    };

    void check(1);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [statusUrl, credentials, resetKey, run]);

  return { view, recheck };
};
