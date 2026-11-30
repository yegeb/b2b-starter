/**
 * Merchant quote requests shared by the HTTP suites (CMPE 48A task Q1).
 *
 * A send names the edit version of the merchant preview, as the Admin quote
 * page does: it reads `GET /admin/quotes/:id/preview` and posts that version.
 */

type Api = {
  get: (url: string, config?: any) => Promise<any>;
  post: (url: string, body?: any, config?: any) => Promise<any>;
};

export type MerchantQuotePreview = {
  order: Record<string, any>;
  edit_version: number;
};

export const previewQuote = async (
  api: Api,
  quoteId: string,
  headers: { headers: Record<string, string> }
): Promise<MerchantQuotePreview> =>
  (await api.get(`/admin/quotes/${quoteId}/preview`, headers)).data;

/** Preview the quote, then send the previewed edit version. */
export const sendQuote = async (
  api: Api,
  quoteId: string,
  headers: { headers: Record<string, string> }
) => {
  const { edit_version } = await previewQuote(api, quoteId, headers);
  return (
    await api.post(`/admin/quotes/${quoteId}/send`, { edit_version }, headers)
  ).data;
};
