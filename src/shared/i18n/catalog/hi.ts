import type { CatalogShape } from './en';

// Same shape as en.ts: `satisfies Catalog<CatalogShape>` makes a missing or extra key a compile
// error. DRAFT wording, pending native-speaker review (see docs/i18n-glossary.md once added).
export type Catalog<T> = { [K in keyof T]: T[K] extends string ? string : Catalog<T[K]> };

export const hi = {
  errors: {
    internal: 'कुछ गलत हो गया',
    otp: {
      sent: '{phoneNumber} पर OTP भेज दिया गया है',
      sentWhatsapp: '{phoneNumber} पर WhatsApp से OTP भेज दिया गया है',
      cooldown: 'दूसरा OTP मांगने से पहले कृपया प्रतीक्षा करें',
      invalid: 'गलत OTP',
      tooManyAttemptsLogin: 'बहुत ज़्यादा गलत प्रयास हुए, कृपया नया लॉगिन OTP मांगें',
      tooManyAttempts: 'बहुत ज़्यादा गलत प्रयास हुए, कृपया नया OTP मांगें',
    },
    session: {
      invalidRefreshToken: 'रिफ्रेश टोकन गलत है या समाप्त हो गया है',
      noActiveSession: 'कोई सक्रिय सेशन नहीं मिला',
    },
    driver: {
      notRegistered: 'ड्राइवर रजिस्टर्ड नहीं है',
      notFound: 'ड्राइवर नहीं मिला',
      notFoundById: 'ड्राइवर {id} नहीं मिला',
      invalidTenant: 'गलत संगठन चुना गया है',
      tenantRelationNotFound: 'ड्राइवर और संगठन का संबंध नहीं मिला',
      orgAccessUnavailable: 'संगठन की पहुँच उपलब्ध नहीं है',
      invalidPhone: 'फ़ोन नंबर सही नहीं है',
      phoneAlreadyRegistered: 'इस फ़ोन नंबर वाला ड्राइवर पहले से रजिस्टर्ड है',
      licenseExists: 'इस लाइसेंस नंबर वाला ड्राइवर पहले से मौजूद है',
      licenceImagesRequired: 'ड्राइविंग लाइसेंस की आगे और पीछे दोनों फोटो ज़रूरी हैं',
      relationExists: 'इस फ्लीट मालिक के साथ संबंध पहले से मौजूद है',
      joinBlocked: 'यह फ्लीट मालिक आपका अनुरोध स्वीकार नहीं कर रहा है',
      inviteNotFound: 'आमंत्रण नहीं मिला',
      inviteExpired:
        'यह आमंत्रण समाप्त हो गया है। फ़्लीट मालिक से दोबारा आमंत्रित करने के लिए कहें',
      phoneMismatch: 'यह मोबाइल नंबर आपके रजिस्टर्ड नंबर से मेल नहीं खाता',
      deleteBlockedActiveLoad: 'आपकी एक ट्रिप चल रही है। अकाउंट हटाने से पहले उसे पूरा करें',
    },
  },
  loads: {
    status: {
      created: 'बनाया गया',
      bids_received: 'बोलियाँ मिलीं',
      truck_assigned: 'ट्रक असाइन किया गया',
      in_transit_loading: 'लोडिंग के लिए रास्ते में',
      reached_loading: 'लोडिंग पॉइंट पर पहुँचा',
      loaded: 'लोड हो गया',
      in_transit_unloading: 'अनलोडिंग के लिए रास्ते में',
      reached_unloading: 'अनलोडिंग पॉइंट पर पहुँचा',
      delivered_ok: 'बिना समस्या के डिलीवर हुआ',
      delivered_with_issues: 'समस्या के साथ डिलीवर हुआ',
      invoice_generated: 'इनवॉइस बना',
      payment: 'भुगतान',
      closed: 'बंद',
      cancelled: 'रद्द',
    },
    source: {
      ownFleet: 'अपना फ्लीट',
      market: 'मार्केट',
      marketWithTransporter: 'मार्केट · {transporter}',
      loadsmart: 'लोडस्मार्ट',
    },
  },
  notifications: {
    vehicleComplianceExpiringSoon: {
      title: 'वाहन का अनुपालन दस्तावेज़ जल्द समाप्त होगा',
      body: 'वाहन {vehicleNo} का {complianceType} 15 दिनों में {expiryDate} को समाप्त हो रहा है। कृपया समाप्ति तिथि से पहले इसका नवीनीकरण करें।',
    },
    vehicleComplianceExpired: {
      title: 'वाहन का अनुपालन दस्तावेज़ समाप्त हो गया',
      body: 'वाहन {vehicleNo} का {complianceType} {expiryDate} को समाप्त हो गया है। वैध दस्तावेज़ अपडेट होने तक वाहन को डिस्पैच से रोका जा सकता है।',
    },
    driverLinkRequested: {
      title: 'ड्राइवर जुड़ने का अनुरोध',
      body: '{driverName} ({phoneNumber}) ने आपके फ्लीट से जुड़ने का अनुरोध किया है। इसे सेटिंग्स → अप्रूवल में देखें।',
    },
    driverLinkAccepted: {
      title: 'ड्राइवर ने आमंत्रण स्वीकार किया',
      body: '{driverName} ({phoneNumber}) ने आपका आमंत्रण स्वीकार कर लिया है और अब आपके फ्लीट से जुड़ गया है।',
    },
    driverAccountDeleted: {
      title: 'ड्राइवर का अकाउंट हटाया गया',
      body: '{driverName} ({phoneNumber}) ने अपना अकाउंट हटा दिया है और अब आपके फ्लीट से जुड़ा नहीं है।',
    },
  },
  driverNotifications: {
    invited: {
      title: 'आपको आमंत्रण मिला है',
      body: '{tenantName} ने आपको अपने फ्लीट से जुड़ने के लिए आमंत्रित किया है। स्वीकार या अस्वीकार करने के लिए ऐप खोलें।',
    },
    joinApproved: {
      title: 'अनुरोध स्वीकार हुआ',
      body: '{tenantName} से जुड़ने का आपका अनुरोध स्वीकार कर लिया गया है।',
    },
    joinRejected: {
      title: 'अनुरोध अस्वीकार हुआ',
      body: '{tenantName} से जुड़ने का आपका अनुरोध अस्वीकार कर दिया गया।',
    },
    // LS_N_0130 — Tracking approved the loading papers.
    papersApproved: {
      title: 'पेपर मंज़ूर हुए',
      body: 'आप {destination} के लिए निकल सकते हैं।',
    },
    // LS_N_0131 — the unloading point, receiver and slot.
    deliveryPoint: {
      title: '{unloadingPoint} पर डिलीवर करें',
      receiver: 'रिसीवर {receiver}।',
      slot: 'स्लॉट {slot}।',
      theUnloadingPoint: 'अनलोडिंग पॉइंट',
    },
    // LS_N_0133 — the load or its truck was cancelled.
    tripCancelled: {
      title: 'ट्रिप रद्द हुई',
      body: '{loadingPoint} न जाएं। ट्रक {vehicleNumber} की अब ज़रूरत नहीं है।',
      theLoadingPoint: 'लोडिंग पॉइंट',
    },
    documentRejected: {
      title: '{docType} फिर से भेजें',
      body: 'फोटो स्वीकार नहीं हुई: {rejectReason}।',
    },
    // LS_N_0129's {{doc_type}}: the load documents a driver sends.
    documentNames: {
      invoice: 'माल का इनवॉइस',
      eway_bill: 'ई-वे बिल',
      signed_lr: 'साइन की हुई LR',
      loading_photo: 'लोडिंग फोटो',
      weighing_slip: 'वज़न पर्ची',
      pod_front: 'POD',
      pod_back: 'POD का पिछला हिस्सा',
      stamped_invoice: 'मुहर लगा इनवॉइस',
      damage_photo: 'नुकसान की फोटो',
    },
    // LS_N_0132 "Send the POD".
    podReminder: {
      title: 'POD भेजें',
      body: 'अनलोडिंग के बाद POD के आगे और पीछे की फोटो लें।',
    },
    loadAssigned: {
      title: 'नया लोड असाइन हुआ',
      bodyMany_one: '{count} लोड आपको असाइन किया गया है',
      bodyMany_other: '{count} लोड आपको असाइन किए गए हैं',
      // LS_N_0128 "New trip" — one load.
      newTripTitle: 'नई ट्रिप: {from} से {to}',
      newTripTitleNoRoute: 'नई ट्रिप',
      newTripBody: 'लोड {loadCode} आपको असाइन किया गया है।',
      reportAtBy: '{reportingTime} तक {loadingPoint} पर पहुँचें।',
      reportAt: '{loadingPoint} पर पहुँचें।',
      reportBy: '{reportingTime} तक पहुँचें।',
      contact: 'संपर्क: {loadingContact}।',
      fleetOwner: 'फ्लीट मालिक: {name} ({phoneNumber})',
      fleetOwnerFallbackName: 'फ्लीट मालिक',
      withFleetOwner: '{message}। {fleetOwner}',
    },
    loadingContactChanged: {
      title: 'लोडिंग संपर्क बदला गया',
      body: '{loadCode} के लिए नया लोडिंग संपर्क: {name}, {phoneNumber}',
    },
    loadingPointChanged: {
      title: 'लोडिंग पॉइंट बदला गया',
      body: '{loadCode} का लोडिंग पॉइंट बदलकर {pointTitle}, {city} कर दिया गया है',
    },
  },
  validation: {
    failed: 'जानकारी सही नहीं है',
    required: 'यह फ़ील्ड आवश्यक है',
    invalid: 'अमान्य मान',
    invalidType: 'गलत प्रकार: {expected} होना चाहिए',
    invalidFormat: 'फ़ॉर्मेट सही नहीं है',
    email: 'सही ईमेल पता दर्ज करें',
    indianMobile: '10 अंकों का भारतीय मोबाइल नंबर दर्ज करें',
    uuid: 'सही ID दर्ज करें',
    url: 'सही URL दर्ज करें',
    regex: 'फ़ॉर्मेट सही नहीं है',
    invalidEnum: 'अमान्य विकल्प। मान्य विकल्प: {options}',
    unrecognizedKeys: 'अज्ञात फ़ील्ड: {keys}',
    notMultipleOf: '{divisor} का गुणज होना चाहिए',
    stringMin_one: 'कम से कम {min} अक्षर होना चाहिए',
    stringMin_other: 'कम से कम {min} अक्षर होने चाहिए',
    stringMax_one: 'अधिकतम {max} अक्षर हो सकता है',
    stringMax_other: 'अधिकतम {max} अक्षर हो सकते हैं',
    numberMin: 'कम से कम {min} होना चाहिए',
    numberMinExclusive: '{min} से अधिक होना चाहिए',
    numberMax: 'अधिकतम {max} हो सकता है',
    numberMaxExclusive: '{max} से कम होना चाहिए',
    arrayMin_one: 'कम से कम {min} आइटम होना चाहिए',
    arrayMin_other: 'कम से कम {min} आइटम होने चाहिए',
    arrayMax_one: 'अधिकतम {max} आइटम हो सकता है',
    arrayMax_other: 'अधिकतम {max} आइटम हो सकते हैं',
    types: {
      string: 'टेक्स्ट',
      number: 'संख्या',
      boolean: 'हाँ या नहीं',
      array: 'सूची',
      object: 'ऑब्जेक्ट',
      date: 'तारीख',
    },
  },
} as const satisfies Catalog<CatalogShape>;
