/** One signed-in user. */
export interface Session {
  readonly userId: string
  readonly expiresAt: number
}

/** Keeps sessions in memory until they expire. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>()

  constructor(private readonly lifetimeMs: number) {}

  create(token: string, userId: string, now: number): Session {
    const session = { userId, expiresAt: now + this.lifetimeMs }
    this.sessions.set(token, session)
    return session
  }

  find(token: string, now: number): Session | undefined {
    const session = this.sessions.get(token)
    if (session === undefined || session.expiresAt > now) return session
    this.sessions.delete(token)
    return undefined
  }
}
