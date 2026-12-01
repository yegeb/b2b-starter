import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useQuote,
  useQuotePreview,
  useRejectQuote,
  useSendQuote,
} from "../../../../hooks/api/quotes";
import QuoteDetails from "../page";

vi.mock("../../../../hooks/api/quotes", () => ({
  useQuote: vi.fn(),
  useQuotePreview: vi.fn(),
  useRejectQuote: vi.fn(),
  useSendQuote: vi.fn(),
}));
vi.mock("@medusajs/dashboard/components", () => ({
  JsonViewSection: () => null,
}));
vi.mock("../../components/quote-details", () => ({
  CostBreakdown: () => null,
  QuoteDetailsHeader: () => null,
  QuoteItems: () => null,
  QuoteTotal: () => null,
}));
vi.mock("../../components/quote-messages", () => ({
  QuoteMessages: () => null,
}));
vi.mock("../../components/quote-document", () => ({
  QuoteDocument: () => null,
}));

type Employee = {
  id: string;
  spending_limit: number;
  company?: { id: string; name: string; currency_code: string };
};

// Use a company currency that differs from the draft order's EUR.
const companyA = {
  id: "comp_a",
  name: "Company A",
  currency_code: "usd",
};

const buildCustomer = (employee?: Employee) => ({
  id: "cus_buyer",
  email: "buyer@example.test",
  phone: null,
  ...(employee ? { employee } : {}),
});

/**
 * Return the quote fields that the Admin API returns for the requested
 * `fields` query: the default quote fields include `*customer`, and each
 * nested relation (employee, then company) is present only when requested.
 */
const mockQuoteApi = (employee?: Employee) => {
  vi.mocked(useQuote).mockImplementation(((
    _id: string,
    query?: { fields?: string }
  ) => {
    const requested = (query?.fields ?? "").split(",");
    const include = (customerPath: string) => {
      if (!employee || !requested.includes(`*${customerPath}.employee`)) {
        return {};
      }

      const { company, ...employeeFields } = employee;
      const withCompany = requested.includes(
        `*${customerPath}.employee.company`
      );

      return {
        employee: withCompany ? { ...employeeFields, company } : employeeFields,
      };
    };

    const customer = buildCustomer();

    return {
      isLoading: false,
      quote: {
        id: "quo_1",
        status: "pending_merchant",
        draft_order_id: "order_1",
        customer: { ...customer, ...include("customer") },
        draft_order: {
          id: "order_1",
          currency_code: "eur",
          customer: {
            ...customer,
            ...include("draft_order.customer"),
          },
        },
      },
    };
  }) as unknown as typeof useQuote);
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={["/quotes/quo_1"]}>
      <Routes>
        <Route path="/quotes/:quoteId" element={<QuoteDetails />} />
      </Routes>
    </MemoryRouter>
  );

const fieldValue = (label: string) =>
  screen.getByText(label).parentElement?.lastElementChild;

let sendQuote: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.mocked(useQuotePreview).mockReturnValue({
    order: { id: "order_1" },
    edit_version: 3,
    isLoading: false,
    isFetching: false,
  } as unknown as ReturnType<typeof useQuotePreview>);
  sendQuote = vi.fn().mockResolvedValue({});
  vi.mocked(useSendQuote).mockReturnValue({
    mutateAsync: sendQuote,
    isPending: false,
  } as unknown as ReturnType<typeof useSendQuote>);
  vi.mocked(useRejectQuote).mockReturnValue({
    mutateAsync: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof useRejectQuote>);
});

describe("Admin quote details", () => {
  it("shows the employee spending limit in the company currency and links to the company", () => {
    mockQuoteApi({ id: "emp_buyer", spending_limit: 1000, company: companyA });

    renderPage();

    expect(fieldValue("Spending Limit")?.textContent).toBe("$1,000.00");

    const companyLink = screen.getByRole("link", { name: "Company A" });
    expect(companyLink.getAttribute("href")).toBe("/companies/comp_a");
  });

  it("shows placeholders for a customer without an employee record", () => {
    mockQuoteApi();

    renderPage();

    expect(fieldValue("Spending Limit")?.textContent).toBe("-");
    expect(fieldValue("Name")?.textContent).toBe("-");
    expect(
      screen
        .queryAllByRole("link")
        .some((link) => link.getAttribute("href")?.includes("/companies/"))
    ).toBe(false);
  });

  it("sends the edit version of the preview that the page shows", async () => {
    mockQuoteApi();
    const user = userEvent.setup();

    renderPage();

    expect(useQuotePreview).toHaveBeenCalledWith("quo_1", { enabled: true });
    await user.click(screen.getByRole("button", { name: "Send Quote" }));
    await user.click(
      await screen.findByRole("button", { name: "actions.continue" })
    );

    await waitFor(() => expect(sendQuote).toHaveBeenCalledTimes(1));
    expect(sendQuote.mock.calls[0][0]).toEqual({ edit_version: 3 });
  });

  it("does not send while the preview reloads", () => {
    mockQuoteApi();
    vi.mocked(useQuotePreview).mockReturnValue({
      order: { id: "order_1" },
      edit_version: 3,
      isLoading: false,
      isFetching: true,
    } as unknown as ReturnType<typeof useQuotePreview>);

    renderPage();

    expect(
      screen.getByRole("button", { name: "Send Quote" }).hasAttribute("disabled")
    ).toBe(true);
  });
});
