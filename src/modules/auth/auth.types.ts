// REGISTER

export type RegisterBody = {
  fullName: string;          // full name from frontend
  businessName?: string;     // salon/business name
  address?: string;
  email: string;
  country?: string;
  countryCode?: string;
  phone?: string;
  password: string;
  terms: boolean;
  /** Language the sign-up screen was shown in — used for the welcome email (the salon has no language of its own yet). */
  language?: string;

  // role should NOT come from frontend normally
  role?: "salon_owner" | "staff" | "client" | "admin";
};


// LOGIN

export type ClientType = "web" | "mobile";

export type LoginBody = {
  email: string;
  password: string;
  clientType?: ClientType; // defaults to "web"
  // Set by the controller from the request, only to record the login for Client Activity Tracking.
  ip?: string | null;
  userAgent?: string | null;
};

/** Native Google sign-in from the mobile app: the ID token from the account picker. */
export type GoogleNativeLoginBody = {
  idToken: string;
  clientType?: ClientType;
  ip?: string | null;
  userAgent?: string | null;
};


// REFRESH TOKEN

export type RefreshBody = {
  refreshToken: string;
};


// LOGOUT

export type LogoutBody = {
  refreshToken: string;
};


// ===================== GOOGLE OAUTH =====================

export type OAuthProvider = "google";

export type GoogleOAuthProfile = {
  provider: "google";
  providerUserId: string; // google sub
  email: string | null;
  fullName: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
};

export type GoogleStatePayload = {
  codeVerifier: string;
  returnTo?: string;
  /** Hash of the cookie given to the browser that started the sign-in. */
  bindingHash?: string;
  createdAt: number;
};
