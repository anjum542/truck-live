(function () {
  const CURRENCY_CONFIG = {
    EUR: { code: "EUR", symbol: "€", ivaRate: 0.23, region: "EUROPE_UK_NO" },
    USD: { code: "USD", symbol: "$", ivaRate: 0.0, region: "US" },
    CAD: { code: "CAD", symbol: "CA$", ivaRate: 0.13, region: "CA" }
  };

  const UI_TRANSLATIONS = {
    en: {
      brand: "TruckGo",
      sendAndBook: "Send & Book Load",
      zeroHiddenTitle: "Transparent Cost Breakdown (Zero Hidden Deductions)",
      carrierNetPayout: "Carrier Net Payout",
      platformFee: "TruckGo Platform Fee",
      ivaTax: "Applicable Tax / EU IVA",
      totalAmount: "Total Amount",
      directContractCheckbox:
        "The transport contract is directly between Shipper and Carrier. TruckGo acts solely as a software marketplace.",
      complianceSectionTitle: "European Compliance & Transport Documents",
      cmrLabel: "CMR Waybill Number",
      egtLabel: "Portuguese e-GT Code",
      carrierLicenseLabel: "Carrier License Number",
      insuranceLabel: "Insurance Policy Number",
      bolLabel: "BOL Number (US/CA Ready)",
      podLabel: "POD Reference (US/CA Ready)",
      invoiceATitle: "Invoice A — Carrier-to-Shipper Freight Receipt",
      invoiceBTitle: "Invoice B — TruckGo-to-User Platform Service Fee Invoice",
      contractRequiredError:
        "Please accept the direct transport contract terms before sending."
    },
    pt: {
      brand: "TruckGo",
      sendAndBook: "Enviar e Reservar Carga",
      zeroHiddenTitle: "Detalhamento Transparente (Zero Deduções Ocultas)",
      carrierNetPayout: "Pagamento Líquido ao Transportador",
      platformFee: "Taxa da Plataforma TruckGo",
      ivaTax: "Imposto Aplicável / IVA",
      totalAmount: "Valor Total",
      directContractCheckbox:
        "O contrato de transporte é celebrado diretamente entre o Expedidor e o Transportador. A TruckGo atua exclusivamente como um marketplace de software.",
      complianceSectionTitle: "Conformidade Europeia e Documentos de Transporte",
      cmrLabel: "Número da Carta de Porte CMR",
      egtLabel: "Código e-GT (Portugal)",
      carrierLicenseLabel: "Número da Licença de Transportador",
      insuranceLabel: "Número da Apólice de Seguro",
      bolLabel: "Número BOL (Pronto para EUA/Canadá)",
      podLabel: "Referência POD (Pronto para EUA/Canadá)",
      invoiceATitle: "Fatura A — Recibo de Frete Transportador para Expedidor",
      invoiceBTitle: "Fatura B — Fatura de Taxa de Serviço da Plataforma TruckGo",
      contractRequiredError:
        "Aceite os termos do contrato direto de transporte antes de enviar."
    },
    es: {
      brand: "TruckGo",
      sendAndBook: "Enviar y Reservar Carga",
      zeroHiddenTitle: "Desglose Transparente (Cero Deducciones Ocultas)",
      carrierNetPayout: "Pago Neto al Transportista",
      platformFee: "Comisión de Plataforma TruckGo",
      ivaTax: "Impuesto Aplicable / IVA",
      totalAmount: "Monto Total",
      directContractCheckbox:
        "El contrato de transporte es directamente entre el Remitente y el Transportista. TruckGo actúa únicamente como un marketplace de software.",
      complianceSectionTitle: "Cumplimiento Europeo y Documentos de Transporte",
      cmrLabel: "Número de Carta de Porte CMR",
      egtLabel: "Código e-GT",
      carrierLicenseLabel: "Número de Licencia del Transportista",
      insuranceLabel: "Número de Póliza de Seguro",
      bolLabel: "Número BOL (Listo para EE. UU./Canadá)",
      podLabel: "Referencia POD (Listo para EE. UU./Canadá)",
      invoiceATitle: "Factura A — Recibo de Flete Transportista a Remitente",
      invoiceBTitle: "Factura B — Factura de Comisión de Plataforma TruckGo",
      contractRequiredError:
        "Acepte los términos del contrato directo de transporte antes de enviar."
    },
    fr: {},
    de: {},
    pl: {},
    ro: {}
  };

  function t(lang = "en", key = "") {
    const active = UI_TRANSLATIONS[lang] || UI_TRANSLATIONS.en;
    return active[key] || UI_TRANSLATIONS.en[key] || key;
  }

  function formatMoney(amount = 0, currency = "EUR") {
    const cfg = CURRENCY_CONFIG[currency] || CURRENCY_CONFIG.EUR;
    return `${cfg.symbol}${Number(amount || 0).toFixed(2)} ${cfg.code}`;
  }

  function calculateCheckoutBreakdown({
    carrierNetPayout = 0,
    platformFee = 5,
    currency = "EUR",
    customIvaRate
  }) {
    const cfg = CURRENCY_CONFIG[currency] || CURRENCY_CONFIG.EUR;
    const net = Number(Number(carrierNetPayout || 0).toFixed(2));
    const fee = Number(Number(platformFee ?? 5).toFixed(2));
    const rate = customIvaRate !== undefined ? Number(customIvaRate) : cfg.ivaRate;
    const ivaAmount = Number((fee * rate).toFixed(2));
    const totalAmount = Number((net + fee + ivaAmount).toFixed(2));

    return {
      currency: cfg.code,
      carrierNetPayout: net,
      platformFee: fee,
      ivaRate: rate,
      ivaAmount,
      totalAmount
    };
  }

  window.TruckGoUI = {
    CURRENCY_CONFIG,
    UI_TRANSLATIONS,
    t,
    formatMoney,
    calculateCheckoutBreakdown
  };
})();
