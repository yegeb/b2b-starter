/* Store Company Query Config */
export const storeCompanyFields = [
  "id",
  "name",
  "logo_url",
  "email",
  "phone",
  "address",
  "city",
  "state",
  "zip",
  "country",
  "currency_code",
  "*employees",
  "*approval_settings",
];

export const storeCompanyQueryConfig = {
  list: {
    defaults: storeCompanyFields,
    isList: true,
  },
  retrieve: {
    defaults: storeCompanyFields,
    isList: false,
  },
};

/*
  Store Employee Query Config

  Any employee of a company can read the other employees, so a store employee
  response returns only the fields that the storefront reads. The routes drop
  each requested field that is not in this list, for example a relation of
  the customer or the company, or internal metadata.
*/
export const storeEmployeeFields = [
  "id",
  "company_id",
  "spending_limit",
  "is_admin",
  "customer.id",
  "customer.email",
  "customer.first_name",
  "customer.last_name",
  "customer.phone",
  "company.id",
  "company.name",
  "company.currency_code",
];

export const storeEmployeeQueryConfig = {
  list: {
    defaults: storeEmployeeFields,
    allowed: storeEmployeeFields,
    isList: true,
  },
  retrieve: {
    defaults: storeEmployeeFields,
    allowed: storeEmployeeFields,
    isList: false,
  },
};

/* Store Approval Settings Query Config */
type ApprovalSettingsField =
  | "id"
  | "company_id"
  | "requires_admin_approval"
  | "requires_sales_manager_approval"
  | "created_at"
  | "updated_at"
  | "deleted_at";

export const storeApprovalSettingsFields: ApprovalSettingsField[] = [
  "id",
  "company_id",
  "requires_admin_approval",
  "requires_sales_manager_approval",
  "created_at",
  "updated_at",
  "deleted_at",
];

export const storeApprovalSettingsQueryConfig = {
  retrieve: {
    defaults: storeApprovalSettingsFields,
    isList: false,
  },
};
