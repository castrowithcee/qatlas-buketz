/**
 * Where the plugins of Better Auth keep what they need, in the names of this database. The columns are in
 * db/migrations, and schema.test.ts compares both.
 */

const snake = (name: string) =>
  name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();

/** The fields whose columns are not called the same. */
const table = (modelName: string, fields: string) => ({
  modelName,
  fields: Object.fromEntries(
    fields
      .trim()
      .split(/\s+/)
      .map((field) => [field, snake(field)]),
  ),
});

export const KEY_TABLE = {
  jwks: table("auth_jwks", "publicKey privateKey createdAt expiresAt"),
};

export const CLIENT_TABLES = {
  oauthClient: table(
    "auth_oauth_client",
    `clientId clientSecret clientDiscoveryId skipConsent enableEndSession subjectType clientCredentialsScopes userId
     createdAt updatedAt softwareId softwareVersion softwareStatement redirectUris postLogoutRedirectUris
     backchannelLogoutUri backchannelLogoutSessionRequired tokenEndpointAuthMethod applicationType jwksUri grantTypes
     responseTypes requirePKCE dpopBoundAccessTokens referenceId`,
  ),
  oauthResource: table(
    "auth_oauth_resource",
    `accessTokenTtl refreshTokenTtl signingAlgorithm signingKeyId allowedScopes customClaims
     dpopBoundAccessTokensRequired createdAt updatedAt policyVersion`,
  ),
  oauthClientResource: table(
    "auth_oauth_client_resource",
    "clientId resourceId createdAt",
  ),
  oauthRefreshToken: table(
    "auth_oauth_refresh_token",
    `clientId sessionId userId referenceId authorizationCodeId requestedUserInfoClaims expiresAt createdAt rotatedAt
     rotationReplayResponse rotationReplayExpiresAt authTime`,
  ),
  oauthAccessToken: table(
    "auth_oauth_access_token",
    `clientId sessionId userId referenceId authorizationCodeId requestedUserInfoClaims refreshId expiresAt createdAt`,
  ),
  oauthConsent: table(
    "auth_oauth_consent",
    "clientId userId referenceId requestedUserInfoClaims createdAt updatedAt",
  ),
  oauthClientAssertion: table("auth_oauth_client_assertion", "expiresAt"),
};
