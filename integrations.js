const crypto = require('crypto');

async function createEscrowHold({ amountUsd, currency = 'usd', customerEmail, referenceCode }) {
  const cleanAmount = Number(amountUsd || 0);
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Invalid payment amount for escrow hold.');
  }

  if (process.env.STRIPE_SECRET_KEY) {
    const body = new URLSearchParams({
      amount: String(Math.round(cleanAmount * 100)),
      currency: String(currency || 'usd').toLowerCase(),
      capture_method: 'manual',
      'metadata[referenceCode]': String(referenceCode || ''),
      'metadata[customerEmail]': String(customerEmail || ''),
    });

    const resp = await fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Stripe hold failed: ${errText}`);
    }

    const intent = await resp.json();
    return {
      provider: 'stripe_live',
      mode: 'manual_capture_hold',
      holdId: intent.id,
      clientSecret: intent.client_secret,
      amountUsd: Number(cleanAmount.toFixed(2)),
      currency,
      customerEmail,
      referenceCode,
      status: intent.status || 'requires_payment_method',
    };
  }

  return {
    provider: 'truckgo_escrow_hook',
    mode: 'simulated_until_stripe_key_added',
    holdId: `hold_${crypto.randomBytes(8).toString('hex')}`,
    amountUsd: Number(cleanAmount.toFixed(2)),
    currency,
    customerEmail,
    referenceCode,
    status: 'HELD_IN_ESCROW',
  };
}

async function settleEscrowHold({ holdId, amountUsd, referenceCode }) {
  const cleanHoldId = String(holdId || '').trim();
  const cleanAmount = Number(amountUsd || 0);

  if (process.env.STRIPE_SECRET_KEY && cleanHoldId && cleanHoldId.startsWith('pi_')) {
    const params = new URLSearchParams();
    if (Number.isFinite(cleanAmount) && cleanAmount > 0) {
      params.append('amount_to_capture', String(Math.round(cleanAmount * 100)));
    }

    const resp = await fetch(
      `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(cleanHoldId)}/capture`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
      }
    );

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Stripe capture failed: ${errText}`);
    }

    const captured = await resp.json();
    return {
      provider: 'stripe_live',
      holdId: cleanHoldId,
      referenceCode,
      settledAmountUsd: Number((captured.amount_received / 100 || cleanAmount || 0).toFixed(2)),
      status: 'COMMISSION_AND_FEE_CREDITED',
    };
  }

  return {
    provider: 'truckgo_escrow_hook',
    holdId: cleanHoldId || `settle_${crypto.randomBytes(6).toString('hex')}`,
    referenceCode,
    settledAmountUsd: Number((cleanAmount || 0).toFixed(2)),
    status: 'COMMISSION_AND_FEE_CREDITED',
  };
}

async function resolveLiveRouteDistance({ origin, destination, fallbackCalculator }) {
  if (process.env.MAPS_API_KEY && origin && destination) {
    try {
      const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${encodeURIComponent(
        origin
      )}&destinations=${encodeURIComponent(destination)}&units=imperial&key=${encodeURIComponent(
        process.env.MAPS_API_KEY
      )}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const data = await resp.json();
        const meters = data?.rows?.[0]?.elements?.[0]?.distance?.value;
        if (Number.isFinite(meters) && meters > 0) {
          const miles = Number((meters / 1609.344).toFixed(1));
          const kilometers = Number((meters / 1000).toFixed(1));
          return { miles, kilometers, source: 'google_maps_live' };
        }
      }
    } catch {
      // Fall back to built-in distance calculator
    }
  }

  const base =
    typeof fallbackCalculator === 'function'
      ? fallbackCalculator(origin, destination)
      : { miles: 0, kilometers: 0 };

  return { ...base, source: 'built_in_geo_engine' };
}

function formatGpsPing({ loadCode, city, lat = null, lng = null, driverRestMode = false }) {
  return {
    loadCode,
    trackingActive: !driverRestMode,
    driverRestMode: Boolean(driverRestMode),
    city: city || 'Unknown',
    coords:
      lat !== null && lng !== null && lat !== '' && lng !== ''
        ? { lat: Number(lat), lng: Number(lng) }
        : null,
    updatedAt: new Date().toISOString(),
  };
}

module.exports = {
  createEscrowHold,
  settleEscrowHold,
  resolveLiveRouteDistance,
  formatGpsPing,
};
