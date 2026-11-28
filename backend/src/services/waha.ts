/**
 * WAHA (WhatsApp HTTP API) Client Service
 * Menangani pengiriman pesan WhatsApp balasan ke pengguna
 */

export class WahaService {
  private baseUrl: string;
  private apiKey: string;

  constructor() {
    this.baseUrl = process.env.WAHA_BASE_URL || 'http://waha-gateway:3000';
    this.apiKey = process.env.WAHA_API_KEY || '';
  }

  /**
   * Mendapatkan nama session yang sedang aktif (WORKING) di WAHA
   */
  async getActiveSession(): Promise<string> {
    try {
      const res = await fetch(`${this.baseUrl}/api/sessions`, {
        headers: this.apiKey ? { 'X-Api-Key': this.apiKey } : {},
      });
      if (res.ok) {
        const sessions: any = await res.json();
        if (Array.isArray(sessions) && sessions.length > 0) {
          const working = sessions.find((s: any) => s.status === 'WORKING') || sessions[0];
          return working.name;
        }
      }
    } catch (e) {
      // ignore
    }
    return 'default';
  }

  /**
   * Memeriksa apakah pengirim/penerima sesuai dengan WAHA_ALLOWED_RECIPIENT yang dikonfigurasi host.
   * Mendukung satu JID/LID atau daftar JID/LID yang dipisahkan koma.
   */
  isAllowedParticipant(chatId: string | undefined | null): boolean {
    const rawAllowed = (process.env.WAHA_ALLOWED_RECIPIENT || '').trim();
    if (!rawAllowed || !chatId) {
      return false;
    }
    const target = chatId.trim();
    const allowedList = rawAllowed
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    return allowedList.includes(target);
  }

  /**
   * Mengirim pesan teks ke nomor WhatsApp (chatId: '628xxx@c.us' atau '@lid')
   * Pengiriman dinonaktifkan secara default sampai host mengonfigurasi WAHA_ALLOWED_RECIPIENT.
   */
  async sendMessage(chatId: string, text: string, sessionName?: string): Promise<boolean> {
    const rawAllowed = (process.env.WAHA_ALLOWED_RECIPIENT || '').trim();
    if (!rawAllowed) {
      console.info('[WAHA] Pengiriman WA dinonaktifkan: WAHA_ALLOWED_RECIPIENT belum dikonfigurasi oleh host.');
      return false;
    }
    if (!this.isAllowedParticipant(chatId)) {
      console.warn('[WAHA] Pengiriman WA diblokir: penerima tidak sesuai dengan WAHA_ALLOWED_RECIPIENT.');
      return false;
    }

    try {
      const session = sessionName || (await this.getActiveSession());
      const url = `${this.baseUrl}/api/sendText`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { 'X-Api-Key': this.apiKey } : {}),
        },
        body: JSON.stringify({
          session: session,
          chatId: chatId,
          text: text,
        }),
      });

      if (!response.ok) {
        console.warn(`[WAHA] Pengiriman pesan gagal (HTTP ${response.status}).`);
        return false;
      }

      console.log('[WAHA] Pesan balasan terkirim.');
      return true;
    } catch (error: any) {
      console.error(`[WAHA] Error koneksi ke WAHA gateway (${this.baseUrl}):`, error.message);
      return false;
    }
  }
}

export const wahaService = new WahaService();
