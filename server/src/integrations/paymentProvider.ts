export interface CheckoutSessionRequest {
  userId: string;
  userEmail: string;
  planId: string;
  planName: string;
  amountCents: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSessionResult {
  configured: boolean;
  provider: string;
  redirectUrl?: string;
  externalSessionId?: string;
  message?: string;
}

export interface PaymentWebhookVerification {
  valid: boolean;
  eventType?: string;
  externalPaymentId?: string;
  userId?: string;
  planId?: string;
  amountCents?: number;
  currency?: string;
}

export interface PaymentProvider {
  readonly providerName: string;
  isConfigured(): boolean;
  createCheckoutSession(req: CheckoutSessionRequest): Promise<CheckoutSessionResult>;
  verifyWebhook(rawBody: string, signatureHeader: string): Promise<PaymentWebhookVerification>;
}

export class UnconfiguredPaymentProvider implements PaymentProvider {
  readonly providerName = 'unconfigured';

  isConfigured(): boolean {
    return false;
  }

  async createCheckoutSession(): Promise<CheckoutSessionResult> {
    return {
      configured: false,
      provider: this.providerName,
      message:
        'Online payment gateway is not configured yet. Administrators can assign or extend plans directly from the Admin Dashboard.',
    };
  }

  async verifyWebhook(): Promise<PaymentWebhookVerification> {
    return { valid: false };
  }
}

export function getPaymentProvider(): PaymentProvider {
  return new UnconfiguredPaymentProvider();
}
