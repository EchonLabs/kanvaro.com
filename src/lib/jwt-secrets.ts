export function getJwtSecret(): string {
  return (process.env.JWT_SECRET || '').trim() || 'your-secret-key'
}

export function getJwtRefreshSecret(): string {
  return (
    process.env.JWT_REFRESH_SECRET ||
    process.env.REFRESH_TOKEN_SECRET ||
    ''
  ).trim() || 'your-refresh-secret-key'
}
