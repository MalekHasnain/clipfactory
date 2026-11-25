// Words that are normally written in capitals: acronyms, brands and Roman numerals ("GTA",
// "POV", "VI"). Known to the title rules, so that such words keep their capitals while shouted
// ordinary words in a video title are calmed down ("ALL 15 ENDINGS" → "all 15 endings").
// Words that are normally written in capitals (acronyms, brands, Roman numerals such as VI).
// In a title written in capitals ("FIFA 23 ASMR CHALLENGE", "ALL 15 ENDINGS") these keep their
// capitals; its other capitalised words are ordinary words that were shouted and are calmed down.
const ACRONYMS = new Set([
  'FIFA', 'UEFA', 'FIBA', 'NASCAR', 'ASMR', 'NASA', 'CERN', 'NOAA', 'USDA', 'FEMA', 'OSHA', 'FDIC', 'USPS', 'FEDEX', 'EBAY', 'TIKTOK', 'XBOX',
  'SEGA', 'NVIDIA', 'ASUS', 'IKEA', 'LEGO', 'LGBTQ', 'PTSD', 'ADHD', 'SWAT', 'ASAP', 'TLDR', 'NSFW', 'YOLO', 'FOMO', 'FWIW', 'LMAO', 'SAAS',
  'HTML', 'HTTP', 'HTTPS', 'SMTP', 'JSON', 'YAML', 'WIFI', 'OLED', 'QLED', 'AMOLED', 'CUDA', 'DLSS', 'MMORPG', 'MOBA', 'JRPG', 'IMSA', 'BTCC', 'TLOU',
]);
const ACRONYMS3 = new Set([
  'GTA', 'NBA', 'NFL', 'NHL', 'MLB', 'MLS', 'UFC', 'CNN', 'BBC', 'FBI', 'CIA', 'NSA', 'DEA', 'HBO', 'WWE', 'NXT', 'AEW', 'MMA', 'FIA', 'WEC', 'DTM',
  'USB', 'GPU', 'CPU', 'SSD', 'HDD', 'RAM', 'HDR', 'QHD', 'UHD', 'FPS', 'RPG', 'RTS', 'MMO', 'DLC', 'NPC', 'HUD', 'UFO', 'VAT', 'IRS', 'CEO', 'CFO',
  'USA', 'UAE', 'DIY', 'FAQ', 'PDF', 'CSV', 'XML', 'CSS', 'SQL', 'API', 'SDK', 'VPN', 'DNS', 'SSH', 'FTP', 'NAS', 'AWS', 'GMB', 'RDR', 'DMC', 'GOW',
  'COD', 'LOL', 'SSB', 'DBZ', 'MHA', 'FOV', 'ELM', 'KBM', 'OGS', 'TDK', 'DMV', 'ATM', 'GDP', 'CPI', 'IPO', 'ETF', 'ROI', 'KPI', 'SEO', 'PPC', 'CRM',
  'ERP', 'EMS', 'MRI', 'CTO', 'LIV', 'MTG', 'DND', 'TCG', 'CCG', 'PVP', 'PVE', 'DPS', 'AOC', 'FOMC', 'IMF', 'WTO', 'OPEC',
  // often seen in gaming and YouTube titles; II, IV, VI, IX … are Roman numerals ("GTA VI", "GTA IV")
  'POV', 'BMW', 'KSI', 'RTX', 'GTX', 'IRL', 'OMG', 'WTF', 'FTW', 'TBH', 'NGL', 'IDK', 'AFK', 'LFG', 'AAA', 'FHD', 'NFT', 'SUV',
  'ATV', 'MVP', 'SMG', 'LMG', 'FFA', 'CTF', 'TDM', 'FPP', 'TPP', 'ESL', 'APD', 'SAS', 'SRT', 'AMG', 'III', 'VII', 'XII', 'XIV', 'XVI', 'XXI',
]);
const ACRONYMS2 = new Set([
  'UK', 'US', 'PC', 'AI', 'TV', 'PS', 'XP', 'HP', 'MP', 'VR', 'AR', 'HD', 'SD', 'DJ', 'MC', 'DC', 'BC', 'AD', 'OK', 'UN', 'EU', 'IO', 'OS', 'MS', 'EA', 'GT', 'SF', 'LA', 'NY', 'IP', 'ID', 'DB', 'UI', 'UX', 'QA', 'QC', 'HR', 'PR', 'AP', 'CD', 'BT',
  'II', 'IV', 'VI', 'IX', 'PD', 'RP', 'KD', 'IG', 'OP', 'GG', 'DM', 'SS', 'VC', 'SA', 'OG',
]);
export const isAcronym = (word) => /^[A-Z0-9]{2,}$/.test(word) && (ACRONYMS.has(word) || ACRONYMS3.has(word) || ACRONYMS2.has(word));
