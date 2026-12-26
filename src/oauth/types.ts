/** Shapes used by both OAuth authorization and refresh endpoints. */
export interface OAuthExchange {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string[] | string;
}
export interface ValidatedIdentity {
  client_id?: string;
  user_id?: string;
  login?: string;
  scopes?: string[] | null;
  expires_in?: number;
}
