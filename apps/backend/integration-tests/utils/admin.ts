import {
  IAuthModuleService,
  IUserModuleService,
} from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { generateTestPassword } from "./passwords";

export const adminHeaders = {
  headers: {},
};

export const createAdminUser = async (adminHeaders, appContainer, api) => {
  const userModule: IUserModuleService = appContainer.resolve(Modules.USER);
  const authModule: IAuthModuleService = appContainer.resolve(Modules.AUTH);
  const user = await userModule.createUsers({
    first_name: "Admin",
    last_name: "User",
    email: "admin@medusa.js",
  });

  // scrypt-kdf is an ES module with only a default export at runtime.
  // Its type declarations list the functions as named exports instead.
  const { default: Scrypt } = (await import("scrypt-kdf")) as unknown as {
    default: {
      kdf: (
        passphrase: string,
        params: { logN: number; r: number; p: number }
      ) => Promise<Uint8Array>;
    };
  };
  const hashConfig = { logN: 15, r: 8, p: 1 };
  const password = generateTestPassword();
  const passwordHash = await Scrypt.kdf(password, hashConfig);

  const authIdentity = await authModule.createAuthIdentities({
    provider_identities: [
      {
        provider: "emailpass",
        entity_id: "admin@medusa.js",
        provider_metadata: {
          password: Buffer.from(passwordHash).toString("base64"),
        },
      },
    ],
    app_metadata: {
      user_id: user.id,
    },
  });

  const { data: { token } } = await api.post("/auth/user/emailpass", {
    email: "admin@medusa.js",
    password,
  });

  adminHeaders.headers["authorization"] = `Bearer ${token}`;

  return { user, authIdentity };
};

export const createStoreUser = async ({
  api,
  storeHeaders,
  email = "test@email.com",
}) => {
  const password = generateTestPassword();
  const registerToken = (
    await api.post("/auth/customer/emailpass/register", {
      email,
      password,
    })
  ).data.token;

  const customer = (
    await api.post(
      "/store/customers",
      {
        email,
      },
      {
        headers: {
          Authorization: `Bearer ${registerToken}`,
          ...storeHeaders.headers,
        },
      }
    )
  ).data.customer;

  const token = (
    await api.post("/auth/customer/emailpass", {
      email,
      password,
    })
  ).data.token;

  return { customer, token };
};
