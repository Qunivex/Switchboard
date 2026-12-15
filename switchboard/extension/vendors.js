// Known chat-widget vendors. Shared by the background, the side panel and the connector.
//
// Most company chat windows come from a small number of vendors. Knowing them lets
// Switchboard connect without the 3-click setup:
//   frames  - hosts (and their subdomains) that serve the vendor's chat window inside a
//             frame. When a tab has a frame from one of these hosts, "Add this tab" asks
//             permission for that host together with the page itself, in one prompt.
//             Frames from hosts that are not listed here are never requested automatically.
//   roots   - selectors for the vendor's widget on the company's own page. They identify
//             the vendor, and keep the automatic finder inside the widget.
//   scripts - text found in the vendor's loader script address, used only to name the vendor.
//
// The finder itself is generic (it looks for an accessible message log, a message box and a
// send control), so a vendor that changes its markup keeps working, and vendors missing from
// this list are usually still found. Entries are best effort: add or correct them freely.

globalThis.SWITCHBOARD_VENDORS = [
  { id: 'intercom', name: 'Intercom', frames: ['intercom.io', 'intercom-messenger.com'], roots: ['#intercom-container', 'iframe[name^="intercom-messenger"]', 'iframe.intercom-messenger-frame', '.intercom-messenger'], scripts: ['widget.intercom.io', 'intercomcdn.com'] },
  { id: 'zendesk', name: 'Zendesk', frames: ['zendesk.com', 'zdassets.com', 'zopim.com'], roots: ['iframe#webWidget', 'iframe[title="Messaging window"]', 'iframe[data-product="web_widget"]', '#ze-snippet ~ iframe'], scripts: ['static.zdassets.com', 'zopim.com'] },
  { id: 'drift', name: 'Drift', frames: ['driftt.com', 'drift.com'], roots: ['#drift-widget', '#drift-frame-chat', '#drift-widget-container'], scripts: ['js.driftt.com'] },
  { id: 'livechat', name: 'LiveChat', frames: ['livechatinc.com', 'livechat.com'], roots: ['#chat-widget-container', 'iframe#chat-widget'], scripts: ['livechatinc.com'] },
  { id: 'hubspot', name: 'HubSpot', frames: ['hubspot.com', 'usemessages.com'], roots: ['#hubspot-messages-iframe-container', 'iframe#hubspot-conversations-iframe'], scripts: ['js.hs-scripts.com', 'js.usemessages.com'] },
  { id: 'freshchat', name: 'Freshchat', frames: ['freshchat.com', 'freshworks.com', 'myfreshworks.com', 'freshdesk.com'], roots: ['#fc_frame', 'iframe#fc_widget', '#freshworks-container'], scripts: ['wchat.freshchat.com', 'fw-cdn.com'] },
  { id: 'tidio', name: 'Tidio', frames: ['tidio.co', 'tidiochat.com'], roots: ['#tidio-chat', 'iframe#tidio-chat-iframe'], scripts: ['code.tidio.co'] },
  { id: 'crisp', name: 'Crisp', frames: ['crisp.chat'], roots: ['.crisp-client', '#crisp-chatbox'], scripts: ['client.crisp.chat'] },
  { id: 'tawk', name: 'tawk.to', frames: ['tawk.to'], roots: ['iframe[title="chat widget"]', '.tawk-min-container'], scripts: ['embed.tawk.to'] },
  { id: 'olark', name: 'Olark', frames: ['olark.com'], roots: ['#olark-wrapper', '#olark-container', '#olark-box-container'], scripts: ['static.olark.com'] },
  { id: 'salesforce', name: 'Salesforce', frames: ['my.site.com', 'force.com', 'salesforce-sites.com', 'salesforce-scrt.com'], roots: ['iframe#embeddedMessagingFrame', 'iframe[name="embeddedMessagingFrame"]', '.embeddedServiceSidebar', '.embeddedMessagingConversationButton'], scripts: ['service.force.com', '/embeddedservice/', 'embeddedMessaging'] },
  { id: 'genesys', name: 'Genesys', frames: ['mypurecloud.com', 'mypurecloud.ie', 'mypurecloud.de', 'mypurecloud.jp', 'mypurecloud.com.au', 'pure.cloud'], roots: ['#genesys-messenger', 'iframe[title*="Genesys" i]', '.cx-widget'], scripts: ['genesys-bootstrap', 'mypurecloud'] },
  { id: 'liveperson', name: 'LivePerson', frames: ['liveperson.net', 'lpsnmedia.net'], roots: ['.lp_maximized', '.lpc_maximized', '.LPMcontainer', '#lpChat'], scripts: ['liveperson.net', 'lptag'] },
  { id: 'zoho', name: 'Zoho SalesIQ', frames: ['salesiq.zoho.com', 'salesiq.zoho.eu', 'salesiq.zoho.in', 'salesiq.zoho.com.au', 'zohopublic.com', 'zohopublic.eu', 'zohopublic.in'], roots: ['iframe#siqiframe', '.zsiq_floatmain', '#zsiq_float', '.siqembed'], scripts: ['salesiq.zoho'] },
  { id: 'ada', name: 'Ada', frames: ['ada.support'], roots: ['iframe#ada-chat-frame', '#ada-entry', '#ada-button-frame'], scripts: ['static.ada.support'] },
  { id: 'chatwoot', name: 'Chatwoot', frames: ['chatwoot.com'], roots: ['#chatwoot_live_chat_widget', '.woot-widget-holder'], scripts: ['chatwoot'] },
  { id: 'gorgias', name: 'Gorgias', frames: ['gorgias.chat', 'gorgias.io'], roots: ['#gorgias-chat-container'], scripts: ['config.gorgias.chat'] },
  { id: 'helpscout', name: 'Help Scout', frames: ['helpscout.net'], roots: ['#beacon-container', '.BeaconContainer'], scripts: ['beacon-v2.helpscout.net'] },
  { id: 'kustomer', name: 'Kustomer', frames: ['kustomerapp.com', 'kustomer.com'], roots: ['#kustomer-ui-sdk-iframe', '[id^="kustomer-"]'], scripts: ['kustomerapp.com'] },
  { id: 'front', name: 'Front', frames: ['frontapp.com', 'frontchat.com'], roots: ['#front-chat-iframe', '#front-chat-holder'], scripts: ['chat-assets.frontapp.com'] },
  { id: 'dynamics', name: 'Microsoft Dynamics 365', frames: ['omnichannelengagementhub.com'], roots: ['[id^="Microsoft_Omnichannel_LCWidget"]'], scripts: ['omnichannelengagementhub.com'] },
  { id: 'sprinklr', name: 'Sprinklr', frames: ['sprinklr.com'], roots: ['#spr-live-chat-frame', '[id^="spr-chat"]'], scripts: ['sprinklr.com'] },
  { id: 'smartsupp', name: 'Smartsupp', frames: ['smartsupp.com', 'smartsuppchat.com'], roots: ['#smartsupp-widget-container', 'iframe#chat-application'], scripts: ['smartsuppchat.com'] },
  { id: 'userlike', name: 'Userlike', frames: ['userlike.com'], roots: ['[id^="userlike"]'], scripts: ['userlike-cdn-widgets'] },
  { id: 'comm100', name: 'Comm100', frames: ['comm100.com', 'comm100.io'], roots: ['[id^="comm100"]'], scripts: ['comm100'] },
  { id: 'botpress', name: 'Botpress', frames: ['botpress.cloud'], roots: ['#bp-web-widget', '#bp-web-widget-container', '.bpWebchat'], scripts: ['botpress.cloud'] },
  { id: 'voiceflow', name: 'Voiceflow', frames: ['voiceflow.com'], roots: ['#voiceflow-chat'], scripts: ['cdn.voiceflow.com'] },
  { id: 'landbot', name: 'Landbot', frames: ['landbot.io'], roots: ['.LandbotLivechat', '.LandbotPopup'], scripts: ['landbot.io'] },
  { id: 'yellow', name: 'Yellow.ai', frames: ['yellow.ai', 'yellowmessenger.com'], roots: ['#ymIframe', '#ymDivBar'], scripts: ['yellowmessenger', 'yellow.ai'] },
  { id: 'podium', name: 'Podium', frames: ['podium.com'], roots: ['#podium-website-widget', '#podium-bubble'], scripts: ['connect.podium.com'] },
  { id: 'jivo', name: 'JivoChat', frames: ['jivosite.com', 'jivo.chat'], roots: ['jdiv', '#jivo-iframe-container'], scripts: ['code.jivosite.com', 'jivo.chat'] },
  { id: 'reamaze', name: 'Re:amaze', frames: ['reamaze.com', 'reamaze.io'], roots: ['#reamaze-widget'], scripts: ['cdn.reamaze.com'] },
  { id: 'helpcrunch', name: 'HelpCrunch', frames: ['helpcrunch.com'], roots: ['.helpcrunch-iframe-wrapper'], scripts: ['widget.helpcrunch.com'] },
  { id: 'forethought', name: 'Forethought', frames: ['forethought.ai'], roots: ['#forethought-chat'], scripts: ['forethought.ai'] },
  { id: 'egain', name: 'eGain', frames: ['egain.cloud', 'egain.net'], roots: ['#egain-chat-wrapper'], scripts: ['egain'] },
  { id: 'nuance', name: 'Nuance', frames: ['inq.com', 'nuance.com', 'touchcommerce.com'], roots: ['#inqChatStage', '#nuanMessagingFrame'], scripts: ['inq.com'] },
  { id: 'servicenow', name: 'ServiceNow', frames: ['service-now.com', 'servicenowservices.com'], roots: ['sn-va-web-client', 'iframe[src*="sn_va_web_client"]'], scripts: ['sn_va_web_client'] },
];

// The vendor whose chat frames are served from this host, if any.
globalThis.switchboardVendorForHost = (host) => {
  host = String(host || '').toLowerCase();
  return globalThis.SWITCHBOARD_VENDORS.find((v) =>
    (v.frames || []).some((s) => host === s || host.endsWith('.' + s))) || null;
};
