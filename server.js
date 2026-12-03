const EQUIPMENT_FACTORS = {
  'Dry Van': 1.0,
  'Reefer': 1.18,
  'Flatbed': 1.15,
  'Power Only': 0.85,
};

function getWeightMultiplier(weightLbs) {
  const lbs = Number(weightLbs);
  if (!Number.isFinite(lbs) || lbs <= 0) {
    throw new Error('Enter a valid weight greater than 0 lbs.');
  }
  if (lbs > 80000) {
    throw new Error('Standard weight limit is up to 80,000 lbs.');
  }
  if (lbs <= 20000) return 0.95;
  if (lbs <= 40000) return 1.0;
  return 1.12; // Heavy loads above 40,000 lbs
}

app.post('/api/auto-rate', (req, res) => {
  try {
    const { origin, destination, miles, role, equipmentType, weightLbs } = req.body;
    const dist = Number(miles);
    const weight = Number(weightLbs);

    if (!origin || !destination || !Number.isFinite(dist) || dist <= 0) {
      return res.status(400).json({ error: 'Enter origin, destination, and valid miles (> 0).' });
    }

    const equip = EQUIPMENT_FACTORS[equipmentType] ? equipmentType : 'Dry Van';
    const equipFactor = EQUIPMENT_FACTORS[equip];
    const weightFactor = getWeightMultiplier(weight);

    const activeRole = CONFIG.PLANS[role] ? role : 'SHIPPER';
    const baseRatePerMile = 3.0;
    const freightAmount = Number((dist * baseRatePerMile * equipFactor * weightFactor).toFixed(2));

    let feePercent = 0;
    let feeAmount = 0;
    let feeHidden = false;

    if (activeRole === 'DRIVER') {
      feeHidden = true;
    } else {
      const p = CONFIG.PLANS[activeRole];
      feePercent = Math.max(0, (p.standardFee || 0) - (p.discount || 0));
      feeAmount = Number(((freightAmount * feePercent) / 100).toFixed(2));
    }

    const receipt = {
      brand: 'TruckGo',
      receiptNo: `TG-${Date.now().toString().slice(-6)}`,
      date: new Date().toLocaleString(),
      origin: origin.trim(),
      destination: destination.trim(),
      miles: dist,
      equipmentType: equip,
      weightLbs: weight,
      role: activeRole,
      freightAmount,
      feeHidden,
      feePercent,
      feeAmount,
    };

    res.json({ receipt });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
