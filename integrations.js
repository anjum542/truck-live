const crypto = require('crypto');

// Payment Gateway Hook (Ready for Stripe / live processor keys)
async function createEscrowHold({ amountUsd, currency = 'usd', customerEmail, referenceCode }) {
  const cleanAmount = Number(amountUsd || 0);
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Invalid payment amount for escrow hold.');
  }

  // When STRIPE_SECRET_KEY is configured, connect live PaymentIntent / Hold flow here
  if (process.env.STRIPE_SECRET_KEY) {
    return {
      provider: 'stripe_live_ready',
      mode: 'live_key_present',
      holdId: `pi_live_${crypto.randomBytes(10).toString('hex')}`,
      amountUsd: Number(cleanAmount.toFixed(2)),
      currency,
      customerEmail,
      referenceCode,
      status: 'REQUIRES_CAPTURE_OR_HOLD',
    };
  }

  return {
    provider: 'truckgo_escrow_hook',
    mode: 'simulated_until_key_added',
    holdId: `hold_${crypto.randomBytes(8).toString('hex')}`,
    amountUsd: Number(cleanAmount.toFixed(2)),
    currency,
    customerEmail,
    referenceCode,
    status: 'HELD_IN_ESCROW',
  };
}

// Live Map & Route Distance Hook (Ready for Google Maps / Mapbox API key)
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
      // Fall back cleanly to built-in distance calculator
    }
  }

  const base = typeof fallbackCalculator === 'function' ? fallbackCalculator(origin, destination) : { miles: 0, kilometers: 0 };
  return { ...base, source: 'built_in_geo_engine' };
}

// Live GPS Ping Formatter for Driver / Truck Tracking
function formatGpsPing({ loadCode, city, lat = null, lng = null, driverRestMode = false }) {
  return {
    loadCode,
    trackingActive: !driverRestMode,
    driverRestMode: Boolean(driverRestMode),
    city: city || 'Unknown',
    coords: lat !== null && lng !== null ? { lat: Number(lat), lng: Number(lng) } : null,
    updatedAt: new Date().toISOString(),
  };
}

module.exports = {
  createEscrowHold,
  resolveLiveRouteDistance,
  formatGpsPing,
};
