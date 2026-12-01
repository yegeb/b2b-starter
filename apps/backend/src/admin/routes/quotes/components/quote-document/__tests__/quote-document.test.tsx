import { QuoteDocument } from "..";
import {
  DOCUMENT_POLL,
  interpretDocumentStatus,
  pollDelayMs,
} from "../document-state";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const QUOTE_ID = "quo_01TEST";
const STATUS_URL = `/admin/quotes/${QUOTE_ID}/document`;
const FILE_URL = `${STATUS_URL}/file`;

const pending = (revision = 1) => ({
  status: 202,
  body: {
    quote_document: {
      quote_id: QUOTE_ID,
      revision,
      reference: `quote-${QUOTE_ID}-sent-r${revision}`,
      state: "pending",
    },
  },
});

const ready = (revision = 1) => ({
  status: 200,
  body: {
    quote_document: {
      quote_id: QUOTE_ID,
      revision,
      reference: `quote-${QUOTE_ID}-sent-r${revision}`,
      state: "ready",
      bytes: 49_356,
      sha256: "a".repeat(64),
      updated_at: "2026-12-01T10:00:00.000Z",
    },
  },
});

const failed = {
  status: 200,
  body: {
    quote_document: {
      quote_id: QUOTE_ID,
      revision: 2,
      reference: `quote-${QUOTE_ID}-sent-r2`,
      state: "failed",
      code: "INVALID_SNAPSHOT",
      reason: "INVALID_SNAPSHOT: lines[0].quantity must be a positive decimal",
      updated_at: "2026-12-01T10:00:00.000Z",
    },
  },
};

type Answer = {
  status: number;
  body?: unknown;
  pdf?: string;
  /** The `Content-Disposition` header of a PDF answer. */
  disposition?: string | null;
};

const jsonResponse = ({ status, body }: Answer) =>
  new Response(JSON.stringify(body ?? {}), {
    status,
    headers: { "content-type": "application/json" },
  });

/** The served revision is in the file name, as the file route of Q3 sets it. */
const pdfResponse = (
  text: string,
  disposition: string | null = `attachment; filename="quote-${QUOTE_ID}-r2.pdf"`
) =>
  new Response(text, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      ...(disposition === null ? {} : { "content-disposition": disposition }),
    },
  });

/** Answers the status route with `statuses` in turn, the last one again. */
const mockApi = (statuses: Answer[], files: Answer[] = []) => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === FILE_URL) {
      const answer = files.shift();
      if (!answer) {
        throw new TypeError("Failed to fetch");
      }
      return answer.pdf !== undefined
        ? pdfResponse(answer.pdf, answer.disposition)
        : jsonResponse(answer);
    }
    if (url === STATUS_URL) {
      const answer = statuses.length > 1 ? statuses.shift()! : statuses[0];
      return jsonResponse(answer);
    }
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const statusCalls = () =>
    fetchMock.mock.calls.filter(([input]) => String(input) === STATUS_URL)
      .length;
  return { fetchMock, statusCalls };
};

/** Lets the pending requests and the timers of `ms` run. */
const advance = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const panel = () => screen.getByTestId("quote-document");
const state = () => panel().getAttribute("data-state");

const renderPanel = (quoteStatus = "pending_customer") =>
  render(
    <QuoteDocument
      quoteId={QUOTE_ID}
      quoteNumber={12}
      quoteStatus={quoteStatus}
    />
  );

describe("interpretDocumentStatus", () => {
  it("reads each state of the status route", () => {
    expect(interpretDocumentStatus(202, pending(3).body)).toEqual({
      kind: "pending",
      revision: 3,
    });
    expect(interpretDocumentStatus(200, ready().body)).toEqual({
      kind: "ready",
      revision: 1,
      bytes: 49_356,
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(interpretDocumentStatus(200, failed.body)).toEqual({
      kind: "failed",
      revision: 2,
      reason: "INVALID_SNAPSHOT: lines[0].quantity must be a positive decimal",
    });
  });

  it("maps the error answers without reading their body", () => {
    expect(interpretDocumentStatus(404, { message: "x" })).toEqual({
      kind: "not_sent",
    });
    expect(interpretDocumentStatus(401, null)).toEqual({ kind: "signed_out" });
    expect(interpretDocumentStatus(503, null)).toEqual({ kind: "unavailable" });
    expect(interpretDocumentStatus(500, null)).toEqual({ kind: "unavailable" });
    expect(interpretDocumentStatus(409, null)).toEqual({ kind: "unavailable" });
  });

  it("treats a malformed body as unavailable", () => {
    expect(interpretDocumentStatus(200, null)).toEqual({ kind: "unavailable" });
    expect(
      interpretDocumentStatus(200, {
        quote_document: { revision: 0, state: "ready" },
      })
    ).toEqual({ kind: "unavailable" });
    expect(
      interpretDocumentStatus(200, {
        quote_document: { revision: 1, state: "ready" },
      })
    ).toEqual({ kind: "unavailable" });
    expect(
      interpretDocumentStatus(200, {
        quote_document: { revision: 1, state: "archived" },
      })
    ).toEqual({ kind: "unavailable" });
  });
});

describe("pollDelayMs", () => {
  it("grows the delay up to the cap and bounds the poll to about a minute", () => {
    const delays = Array.from(
      { length: DOCUMENT_POLL.checks - 1 },
      (_, index) => pollDelayMs(index + 1)
    );
    expect(delays).toEqual([2000, 3000, 4500, 6750, 10125, 15000, 15000]);
    expect(delays.reduce((sum, delay) => sum + delay, 0)).toBe(56_375);
  });
});

describe("QuoteDocument", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stops polling a pending PDF after the bound and asks for a later refresh", async () => {
    const { statusCalls } = mockApi([pending()]);
    renderPanel();

    await advance();
    expect(state()).toBe("pending");
    expect(panel().textContent).toContain("The PDF is being generated");
    expect(panel().textContent).toContain("Revision 1");

    await advance(10 * 60_000);
    expect(statusCalls()).toBe(DOCUMENT_POLL.checks);
    expect(state()).toBe("stalled");
    expect(panel().textContent).toContain(
      "The PDF is still being generated. Refresh the page later."
    );

    // No timer is left, so the page sends no more requests.
    await advance(10 * 60_000);
    expect(statusCalls()).toBe(DOCUMENT_POLL.checks);

    // A manual check starts one new bounded poll.
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await advance(10 * 60_000);
    expect(statusCalls()).toBe(2 * DOCUMENT_POLL.checks);
  });

  it("shows the download when a pending PDF becomes ready", async () => {
    const { statusCalls } = mockApi([pending(), pending(), ready()]);
    renderPanel();

    await advance();
    expect(state()).toBe("pending");
    await advance(pollDelayMs(1));
    expect(state()).toBe("pending");
    await advance(pollDelayMs(2));
    expect(state()).toBe("ready");
    expect(panel().textContent).toContain("48.2 KB");
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeTruthy();

    await advance(10 * 60_000);
    expect(statusCalls()).toBe(3);
  });

  it("shows the redacted reason of a failed PDF without a download", async () => {
    mockApi([failed]);
    renderPanel();

    await advance();
    expect(state()).toBe("failed");
    expect(panel().textContent).toContain("Revision 2");
    expect(panel().textContent).toContain(
      "Reason: INVALID_SNAPSHOT: lines[0].quantity must be a positive decimal"
    );
    expect(screen.queryByRole("button", { name: "Download PDF" })).toBeNull();
  });

  it.each([
    [404, "not_sent", "The PDF is generated when you send the quote."],
    [401, "signed_out", "Sign in again to see the PDF."],
    [503, "unavailable", "The PDF is temporarily unavailable."],
  ])(
    "shows a %i answer as %s without polling",
    async (status, expected, text) => {
      const { statusCalls } = mockApi([{ status, body: { message: "x" } }]);
      renderPanel();

      await advance(10 * 60_000);
      expect(state()).toBe(expected);
      expect(panel().textContent).toContain(text);
      expect(statusCalls()).toBe(1);
    }
  );

  it("treats a network error as unavailable and checks again on request", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse(ready()));
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    await advance();
    expect(state()).toBe("unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await advance();
    expect(state()).toBe("ready");
  });

  it("reads the state again when the quote status changes", async () => {
    const { statusCalls } = mockApi([ready(1), pending(2)]);
    const { rerender } = renderPanel("pending_customer");

    await advance();
    expect(panel().textContent).toContain("Revision 1");

    rerender(
      <QuoteDocument
        quoteId={QUOTE_ID}
        quoteNumber={12}
        quoteStatus="customer_rejected"
      />
    );
    await advance();
    expect(statusCalls()).toBe(2);
    expect(state()).toBe("pending");
    expect(panel().textContent).toContain("Revision 2");
  });

  it("tells the merchant that draft changes after a reopen are not in the PDF", async () => {
    mockApi([ready(1)]);
    renderPanel("customer_rejected");

    await advance();
    expect(state()).toBe("ready");
    expect(panel().textContent).toContain(
      "Changes after revision 1 are not in the PDF until you send the quote again."
    );
  });

  it("does not show the reopen note for a quote that waits for the buyer", async () => {
    mockApi([ready(1)]);
    renderPanel("pending_customer");

    await advance();
    expect(panel().textContent).not.toContain("Changes after revision");
  });

  it("keeps polling a pending PDF after a failed or hanging read", async () => {
    const answers = [
      () => Promise.resolve(jsonResponse(pending())),
      () => Promise.resolve(jsonResponse({ status: 503 })),
      (signal: AbortSignal) =>
        new Promise<Response>((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          )
        ),
      () => Promise.resolve(jsonResponse(ready())),
    ];
    const fetchMock = vi.fn((_: RequestInfo | URL, init?: RequestInit) =>
      answers.shift()!(init!.signal!)
    );
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    await advance();
    await advance(pollDelayMs(1));
    expect(state()).toBe("pending");
    await advance(pollDelayMs(2));
    expect(state()).toBe("pending");
    await advance(DOCUMENT_POLL.requestTimeoutMs);
    expect(state()).toBe("pending");
    await advance(pollDelayMs(3));
    expect(state()).toBe("ready");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("stops polling when the page closes", async () => {
    const { statusCalls } = mockApi([pending()]);
    const { unmount } = renderPanel();

    await advance();
    unmount();
    await advance(10 * 60_000);
    expect(statusCalls()).toBe(1);
  });

  describe("download", () => {
    let clicked: { href: string; download: string }[];

    beforeEach(() => {
      clicked = [];
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function (this: HTMLAnchorElement) {
          clicked.push({ href: this.href, download: this.download });
        }
      );
      URL.createObjectURL = vi.fn(() => "blob:quote-document");
      URL.revokeObjectURL = vi.fn();
    });

    it("saves the PDF from the file route with the quote number and revision", async () => {
      const { fetchMock } = mockApi([ready(2)], [{ status: 200, pdf: "%PDF" }]);
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(fetchMock).toHaveBeenCalledWith(
        FILE_URL,
        expect.objectContaining({ credentials: "include" })
      );
      expect(clicked).toEqual([
        { href: "blob:quote-document", download: "quote-12-r2.pdf" },
      ]);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("checks the state again when the file route answers 409", async () => {
      const { statusCalls } = mockApi(
        [ready(1), failed],
        [{ status: 409, body: { message: "The quote document is failed" } }]
      );
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(clicked).toEqual([]);
      expect(statusCalls()).toBe(2);
      expect(state()).toBe("failed");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("keeps the 409 message while the state that was checked again is the same", async () => {
      mockApi([ready(1)], [{ status: 409, body: { message: "x" } }]);
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(state()).toBe("ready");
      expect(screen.getByRole("alert").textContent).toContain(
        "The PDF is not ready. Its state was checked again."
      );
    });

    it("removes a download error when the state of the PDF changes", async () => {
      mockApi(
        [ready(1), pending(2), ready(2)],
        [{ status: 409, body: { message: "x" } }]
      );
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();
      expect(state()).toBe("pending");
      expect(screen.queryByRole("alert")).toBeNull();

      await advance(pollDelayMs(1));
      expect(state()).toBe("ready");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("names the file after the served revision and shows it when the shown revision is old", async () => {
      const { statusCalls } = mockApi(
        [ready(1), ready(2)],
        [{ status: 200, pdf: "%PDF" }]
      );
      renderPanel();
      await advance();
      expect(panel().textContent).toContain("Revision 1");

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(clicked).toEqual([
        { href: "blob:quote-document", download: "quote-12-r2.pdf" },
      ]);
      expect(statusCalls()).toBe(2);
      expect(panel().textContent).toContain("Revision 2");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
      [401, "Your session has ended. Sign in again to download the PDF."],
      [503, "The PDF is temporarily unavailable. Try again later."],
    ])("shows a %i answer of the file route", async (status, message) => {
      mockApi([ready()], [{ status, body: { message: "x" } }]);
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(clicked).toEqual([]);
      expect(screen.getByRole("alert").textContent).toContain(message);
      expect(state()).toBe("ready");
    });

    it("refuses a PDF answer that does not name its revision", async () => {
      mockApi([ready(2)], [{ status: 200, pdf: "%PDF", disposition: null }]);
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(clicked).toEqual([]);
      expect(screen.getByRole("alert").textContent).toContain(
        "The PDF is temporarily unavailable."
      );
    });

    it("refuses a file answer that is not a PDF", async () => {
      mockApi([ready()], [{ status: 200, body: { url: "https://x" } }]);
      renderPanel();
      await advance();

      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      await advance();

      expect(clicked).toEqual([]);
      expect(screen.getByRole("alert").textContent).toContain(
        "The PDF is temporarily unavailable."
      );
    });
  });
});
