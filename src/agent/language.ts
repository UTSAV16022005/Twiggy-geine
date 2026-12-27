import {
  translations,
  type Language,
  type LanguageOption,
} from "../languages.ts";
import { allergenLabels } from "./intent.ts";

type Regional = keyof typeof translations;
// Use explicit cues for Roman input. Shared dish names alone don't imply a language.
const cues: Record<Regional, RegExp> = {
  te: /[\u0c00-\u0c7f]|\b(?:naaku|naku|kavali|kaavali|kavaali|lopu|lekunda|cheyyandi|cheyandi|chupinchu|cheppu|avunu|vaddu|pallilu|marchandi)\b/,
  kn: /[\u0c80-\u0cff]|\b(?:nanage|nange|beku|bekagide|eradu|olage|illade|maadi|madi|torisi|haudu|beda)\b/,
  ta: /[\u0b80-\u0bff]|\b(?:enakku|enaku|vendum|venum|vendam|irandu|illama|illamal|kaatu|sollu|aam|aama|pannunga)\b/,
  ml: /[\u0d00-\u0d7f]|\b(?:enikku|enik|venam|randu|ullil|illathe|kaanikkuka|athe|venda)\b/,
  bn: /[\u0980-\u09ff]|\b(?:amake|amar|duto|modhye|dekhao|chara|hyan|korun)\b/,
  mr: /(?:मला|माझ|दोन|हवा|हवी|पाहिजे|मध्ये|आत|नको|दाखवा|करा|नाही|रुपयांच्या|शिवाय|सांगा|होय|^हो[.!।]*$|स्वस्त)|\b(?:mala|pahije|madhe|aat|shivay|dakhava|nako)\b/,
  hi: /[\u0900-\u097f]|\b(?:mujhe|mujhey|chahiye|chahie|dikhao|batao|sujhao|rupaye|andar|bina|isko|haan|nahi|nahin|nhi|mat karo|sasta)\b/,
};
const vocabulary: Record<string, string> = {
  "1": "एक एकच ఒక ఒకటి ఒకటిగా ಒಂದಾಗಿ ಒಂದು ஒரு ஒன்று ஒன்றாக ഒരു ഒന്ന് এক একটা একটি ek oka okati ondu oru ondru onnu ekti ekta",
  "2": "दो दोन రెండు ಎರಡು இரண்டு இரண்டாக രണ്ട് দুই দুটো দুটি do don rendu eradu irandu randu duto",
  "3": "तीन మూడు ಮೂರು மூன்று മൂന്ന് তিন তিনটি teen moodu mudu mooru moondru moonu tin",
  "4": "चार నాలుగు ನಾಲ್ಕು நான்கு നാല് চার chaar char nalugu naalku naangu naalu",
  "5": "पाँच पांच पाच ఐదు ಐದು ஐந்து അഞ്ച് পাঁচ paanch aidu ainthu anchu",
  "6": "छह सहा ఆరు ಆರು ஆறு ആറ് ছয়",
  "7": "सात ఏడు ಏಳು ஏழு ഏഴ് সাত",
  "8": "आठ ఎనిమిది ಎಂಟು எட்டு എട്ട് আট",
  "9": "नौ नऊ తొమ్మిది ಒಂಬತ್ತು ஒன்பது ഒമ്പത് নয়",
  "10": "दस दहा పది ಹತ್ತು பத்து പത്ത് দশ",
  dosa: "डोसा डोसे दोसा दोसे దోశ దోస దోసె దోసెలు దోశలు దోసలు ದೋಸೆ ದೋಸ ದೋಸೆಗಳು தோசை தோசைகள் ദോശ ദോശകൾ দোসা ধোসা dosai dose doselu doshalu dosas dosha",
  masala: "मसाला మసాలా ಮಸಾಲೆ ಮಸಾಲಾ மசாலா മസാല মশলা মাসালা",
  idli: "इडली ఇడ్లీ ఇడ్లి ఇడ్లీలు ಇಡ್ಲಿ இட்லி இட்லிகள் ഇഡലി ইডলি idly idlis",
  sambar: "सांभर सांबार సాంబార్ ಸಾಂಬಾರ್ சாம்பார் സാമ്പാർ সাম্বার",
  vada: "वड़ा वडा వడ ವಡೆ வடை വട বড়া",
  biryani:
    "बिरयानी बिर्याणी बिरियानी బిర్యానీ బిర్యాని ಬಿರಿಯಾನಿ ಬಿರ್ಯಾನಿ பிரியாணி ബിരിയാണി বিরিয়ানি biriyani biryani",
  chicken: "चिकन చికెన్ ಕೋಳಿ ಚಿಕನ್ சிக்கன் கோழி ചിക്കൻ চিকেন মুরগির",
  paneer: "पनीर పనీర్ ಪನೀರ್ பனீர் പനീർ পনির",
  butter: "बटर బటర్ ಬಟರ್ பட்டர் ബട്ടർ বাটার",
  rice: "चावल भात అన్నం రైస్ ಅನ್ನ ರೈಸ್ சாதம் ரைஸ் ചോറ് রাইস ভাত",
  lemon: "नींबू నిమ్మ ನಿಂಬೆ எலுமிச்சை നാരങ്ങ লেবু",
  pizza: "पिज्जा पिज़्ज़ा పిజ్జా ಪಿಜ್ಜಾ பீட்சா പിസ്സ পিৎজা",
  burger: "बर्गर బర్గర్ ಬರ್ಗರ್ பர்கர் ബർഗർ বার্গার",
  thali: "थाली थाळी థాలి ಥಾಲಿ தாலி താലി থালি",
  jain: "जैन జైన్ ಜೈನ ஜெயின் ജൈന জৈন",
  meat: "मांस మాంసం ಮಾಂಸ இறைச்சி മാംസം মাংস",
  vegetarian:
    "शाकाहारी शाकाहार वेज శాకాహారం శాఖాహారం వెజ్ ಸಸ್ಯಾಹಾರಿ ಸಸ್ಯಾಹಾರ ವೆಜ್ சைவம் சைவ வெஜ் സസ്യാഹാരം വെജ് নিরামিষ ভেজ shakahari shakaahari sasyahari saivam veg",
  vegan: "वीगन వీగన్ ವೀಗನ್ வீகன் വീഗൻ ভিগান",
  peanut:
    "मूंगफली मूँगफली शेंगदाणे शेंगदाणा పల్లీలు పల్లీల పల్లీ వేరుశెనగ వేరుశనగలు వేరుశెనగలు వేరుసెనగ వేరుశనగ ಕಡಲೆಕಾಯಿ ಶೇಂಗಾ ನೆಲಗಡಲೆ வேர்க்கடலை நிலக்கடலை കപ്പലണ്ടി നിലക്കടല চিনাবাদাম moongfali mungfali moongphali pallilu palli verusenaga kadalekayi shenga verkadalai nilakkadalai groundnut peanuts",
  milk: "दूध दूधाचे दुध పాలు ಹಾಲು ಹಾಲಿನ பால் പാൽ দুধ doodh paalu haalu paal dairy",
  egg: "अंडा अंडे अंडी గుడ్డు గుడ్లు ಮೊಟ್ಟೆ முட்டை മുട്ട ডিম anda ande guddu motte muttai mutta eggs",
  nuts: "मेवे नट्स काजू జీడిపప్పు నట్స్ ಗೋಡಂಬಿ ಬಾದಾಮಿ முந்திரி நட்ஸ் കശുവണ്ടി বাদাম cashew cashews almonds",
  soy: "सोया సోయా ಸೋಯಾ சோயா സോയ সয়া soya",
  gluten:
    "ग्लूटेन गेहूं गेहूँ గ్లూటెన్ గోధుమ ಗ್ಲುಟನ್ ಗೋಧಿ குளூட்டன் கோதுமை ഗ്ലൂട്ടൻ ഗോതമ്പ് গ্লুটেন গম wheat",
  shellfish: "झींगा రొయ్యలు ಸೀಗಡಿ இறால் ചെമ്മീൻ চিংড়ি prawns shrimp",
  allergy:
    "एलर्जी एलर्जिक अॅलर्जी అలెర్జీ ఎలర్జీ ಅಲರ್ಜಿ ஒவ்வாமை அலர்ஜி അലർജി অ্যালার্জি এলার্জি allergic allergies intolerance",
  without:
    "बिना बगैर छोड़कर शिवाय नकोत లేకుండా లేక ಇಲ್ಲದೆ இல்லாமல் இன்றி ഇല്ലാതെ ছাড়া বাদ bina bagair shivay lekunda illade illama illamal illathe chara avoid exclude",
  rupees:
    "रुपए रुपये रूपए रुपयों रुपयांच्या रूपये రూపాయలు రూపాయల రూపాయలలో రూపాయల్లో ರೂಪಾಯಿ ರೂಪಾಯಿಯ ರೂಪಾಯಿಗಳ ரூபாய் ரூபாய்க்கு രൂപ টাকা টাকার rupaye rupay roopayalu rupayalu rupayi roobai taka rs inr",
  within:
    "अंदर अन्दर तक भीतर आत मध्ये లోపు లోపల ಒಳಗೆ ಒಳಗಾಗಿ ಒಳಗಡೆ குள் க்குள் உள்ளே உள்ளாக ரூபாய்க்குள் ரூபாயில் ഉള്ളിൽ രൂപയ്ക്കുള്ളിൽ মধ্যে andar lopu lopala olage kulla kullae ullil madhe aat modhye budget",
  under: "कम नीचे తక్కువ ಕಡಿಮೆ கீழ் குறைவாக താഴെ কম kam takkuva kadime keezh below",
  minutes:
    "nimishalu मिनट मिनटों मिनिटे मिनिटांत నిమిషాలు నిమిషాల్లో నిమిషాల నిమిషాలలో ನಿಮಿಷ ನಿಮಿಷದಲ್ಲಿ ನಿಮಿಷಗಳಲ್ಲಿ நிமிடம் நிமிடங்கள் நிமிடத்தில் நிமிடங்களில் நிமிடங்களுக்குள் മിനിറ്റ് മിനിറ്റിൽ মিনিট মিনিটের nimishallo nimishadalli nimidam mins min",
  spicy:
    "तीखा तीखी तिखट కారం కారంగా ಖಾರ ಖಾರವಾಗಿ காரம் காரமான എരിവുള്ള ঝাল teekha tikha teekhi tikhi karam kaaram khara kaara kaaramana",
  dessert:
    "मीठा मिठाई गोड తీపి తీపిగా స్వీట్ ಸಿಹಿ இனிப்பு മധുരം মিষ্টি meetha meethi meeta mithai sweet sweets desserts teepi theepi sihi inippu",
  breakfast: "नाश्ता नाश्ता అల్పాహారం ತಿಂಡಿ காலைஉணவு പ്രഭാതഭക്ഷണം জলখাবার nashta tiffin",
  dinner: "डिनर డిన్నర్ ಊಟಕ್ಕೆ இரவுணவு അത്താഴം ডিনার",
  something:
    "कुछ खाना भोजन खाने जेवण काही ఏదైనా ఏమైనా భోజనం ಏನಾದರೂ ಊಟ ஏதாவது உணவு എന്തെങ്കിലും ഭക്ഷണം কিছু খাবার kuch khana edaina emaina yedaina yenadaru ethavathu food anything",
  suggest:
    "दिखाओ दिखाना दिखाइए बताओ बताइए सुझाओ सुझाव दाखवा सांगा చూపించు చూపించండి చూపు చూపండి చెప్పండి చెప్పు సూచించండి ತೋರಿಸಿ ಹೇಳಿ ಸೂಚಿಸಿ காட்டு காட்டவும் காட்டுங்கள் சொல்லுங்கள் பரிந்துரைக்கவும் കാണിക്കുക പറയൂ দেখাও দেখান বলুন dikhao batao sujhao chupinchu chupinchandi cheppu cheppandi torisi kaatu sollu kaanikkuka dekhao dakhava show recommend find",
  order: "ऑर्डर आर्डर ఆర్డర్ ఆర్డరు ಆರ್ಡರ್ ஆர்டர் ഓർഡർ অর্ডার",
  want: "चाहिए चाहिये चाहिएँ लाओ मंगाओ देना दीजिए भेजो दीजिये हवा हवी हवेत पाहिजे द्या కావాలి కావాలీ ఇవ్వండి పంపండి తెప్పించు ಬೇಕು ಕೊಡಿ ಕಳುಹಿಸಿ வேண்டும் கொடுங்கள் വേണം തരൂ চাই দিন দাও chahiye chahie pahije kavali kaavali kavaali beku bekagide kodi venum vendum venam chai din need add जोड़ो जोड़ें చేర్చండి ಸೇರಿಸಿ சேர்க்கவும் ചേർക്കുക যোগ",
  cart: "कार्ट कार्टमध्ये కార్ట్ ಕಾರ್ಟ್ கூடை கார்ட் കാർട്ട് কার্ট",
  clear: "खाली साफ रिकामे ఖాళీ ಖಾಲಿ காலி காலியாக ശൂന്യം খালি empty",
  remove:
    "हटाओ हटाएं हटाएँ काढा తొలగించండి తీసేయి ತೆಗೆದುಹಾಕಿ நீக்கு நீக்கவும் നീക്കുക সরান hatao",
  preview: "समीक्षा प्रीव्यू ప్రివ్యూ ಪರಿಶೀಲಿಸಿ ಮುನ್ನೋಟ முன்னோட்டம் പ്രിവ്യൂ প্রিভিউ checkout",
  change:
    "करो कर दें बदलो करा बदला చేయండి చెయ్యండి మార్చండి చెయ్యి ಮಾಡಿ ಬದಲಿಸಿ செய்யவும் செய் மாற்றவும் மாற்றுங்கள் ചെയ്യുക മാറ്റുക করুন বদলান karo kar kara cheyandi cheyyandi marchandi chey maadi madi pannunga cheyyuka korun make set change",
  track:
    "कहाँ कहां स्थिति कुठे ఎక్కడ స్థితి ಎಲ್ಲಿ ಸ್ಥಿತಿ எங்கே நிலை എവിടെ কোথায় অবস্থা ట్రాక్ ट्रैक ಟ್ರ್ಯಾಕ್ டிராக் ട്രാക്ക് ট্র্যাক status",
  cancel: "रद्द कैंसल రద్దు క్యాన్సిల్ ರದ್ದು ರத்து റദ്ദാക്കുക റദ്ദ് বাতিল cancel",
  cheaper: "सस्ता सस्ती स्वस्त చవకగా ಅಗ್ಗವಾಗಿ மலிவாக সস্তা sasta",
  yes: "हाँ हाँजी हां हो होय అవును ಹೌದು ஆமாம் ஆம் അതെ হ্যাঁ avunu haudu aam aama athe hyan haan yes okay ok confirm",
  no: "नहीं नही मत नको नाही వద్దు వద్ద ಬೇಡ வேண்டாம் இல்லை വേണ്ട ഇല്ല না vaddu beda vendam venda nako nahi nahin nhi mat stop never not no",
  and: "और आणि మరియు ఇంకా ಮತ್ತು மற்றும் ഒപ്പം এবং আর",
  _: "എനിക്ക് मुझे मेरा मेरी मेरे लिए को में के की का से है हैं हूँ भी कृपया इस इसे इसको जी मुझे वाली वाला चाहिएगा मला माझे माझा च्या आहे నాకు నా ఇది దీన్ని దాన్ని తో కు కి లో దయచేసి ఉంది ನನಗೆ ನನ್ನ ಇದನ್ನು ಇದು ದಯವಿಟ್ಟು ಇದೆ எனக்கு என் எனது இதை எனக்கு தயவுசெய்து உள்ளது எനിക്ക് എന്റെ ഇത് ദയവായി ആണ് আমাকে আমার এটা আছে করে দয়া mujhe mujhey mujko bhai mere liye isko ise ke se ka mein hai ji mala naaku naku naa lo nanage nange enakku enaku enikku enik amake amar it to my the please i me for a an",
};

const lexicon = new Map<string, string>();
for (const [term, aliases] of Object.entries(vocabulary)) {
  for (const word of [term, ...aliases.split(" ")])
    lexicon.set(word.normalize("NFC"), term);
}
const digits = "०০௦౦೦൦";
function decimal(c: string) {
  for (const zero of digits) {
    const n = c.charCodeAt(0) - zero.charCodeAt(0);
    if (n >= 0 && n <= 9) return String(n);
  }
  return c;
}
function detect(text: string, previous?: Language) {
  const languages = Object.keys(cues) as Regional[];
  // Marathi shares Devanagari with Hindi. A shared menu term can keep the previous choice.
  const match = languages.find((lang) => cues[lang].test(text));
  if (!match && /\brendu\b/.test(text)) return previous === "ta" ? "ta" : "te";
  if (
    match === "hi" &&
    previous === "mr" &&
    !/मुझे|चाहिए|हाँ|नहीं|दिखाओ|अंदर/.test(text)
  )
    return "mr";
  return match;
}

export type Utterance = {
  message: string;
  language: Language;
  uncertain?: boolean;
};
export function interpret(
  message: string,
  choice: LanguageOption = "auto",
  previous?: Language,
): Utterance {
  const text = message
    .normalize("NFC")
    .toLowerCase()
    .replace(/\p{Nd}/gu, decimal)
    .replace(/(\d),(?=\d{3}\b)/g, "$1");
  const source = detect(text, previous);
  // Preserve English replies for legacy Hinglish sessions.
  const detected =
    source === "hi" && !/[\u0900-\u097f]/.test(text) ? undefined : source;
  const language = choice !== "auto" ? choice : (detected ?? previous ?? "en");
  // Ordinary English requests still go through the complete existing parser.
  if (!source)
    return { message: message.replace(/\p{Nd}/gu, decimal), language };

  const words = text.match(/[\p{L}\p{M}]+|\d+|₹|<=?|≤/gu) ?? [];
  // Acceptance must match the original utterance in full. Never derive it by
  // discarding unknown words, negation, numbers, punctuation or filler.
  const single = text.replace(/[.!।]+$/u, "").trim();
  const answer = lexicon.get(single);
  // "aam" also means mango in Hindi. Accept the Roman short form
  // only in an established Tamil exchange.
  if (single === "aam" && previous !== "ta" && choice !== "ta")
    return { message: "clarify", language, uncertain: true };
  if (answer === "yes" || answer === "no") return { message: answer, language };
  if (/^(?:हाँ जी|हां जी|haan ji)$/.test(single))
    return { message: "yes", language };

  const question = /[?？؟]/.test(text);
  let uncertain = /\d[.,]\d|[-−]\s*\d/.test(text);
  const terms = words
    .map((word, i) => {
      if (
        (word === "do" && (words[i - 1] === "kar" || words[i + 1] === "not")) ||
        (word === "दो" && words[i - 1] === "कर")
      )
        return "_";
      if (
        word === "₹" ||
        (/^(rs|inr)$/.test(word) && /^\d+$/.test(words[i + 1]))
      )
        return "currency";
      // English comparison words come before a number, regional postpositions after it.
      if (["within", "budget", "under", "below"].includes(word))
        return word === "within" || word === "budget"
          ? "prefixWithin"
          : "prefixUnder";
      if (word === "<") return "prefixUnder";
      if (word === "<=" || word === "≤") return "prefixWithin";
      if (/^\d+$/.test(word)) return word;
      const token = lexicon.get(word);
      if (token) return token;
      if (
        /^(?:jain|mild|salad|tikka|dal|naan|paratha|puri|pasta|samosa|dum|fried|noodles|ice|cream|brownie|roll|curry|lunch|snack|sandwich|soup|pav|bhaji|gulab|jamun|upma|roti|tandoori|mutton|fish|chocolate|plates?|portions?)$/.test(
          word,
        )
      )
        return word;
      uncertain = true;
      return "_";
    })
    .filter((w) => w !== "_");
  // Regional languages often put "no" after the spice word. Only a
  // complete preference can bypass the ambiguous-negation check below.
  // In particular, never turn a negated order or approval into an action.
  if (
    !uncertain &&
    !question &&
    /^spicy(?: something)? no(?: want)?$/.test(terms.join(" ")) &&
    !/\b(?:add|stop|never|not|mat)\b/.test(text)
  )
    return { language, message: "not spicy" };
  const has = (term: string) => terms.includes(term);
  // An unresolved mixed negation must never become a positive heat request
  // just because an allergen in the same message accounts for "no".
  const negativeHeat = /\bspicy(?: something)? no\b/.test(terms.join(" "));
  const exclusion = has("without") || has("allergy") || has("no");
  const allergens = terms.filter(
    (t) => allergenLabels(t).length || (t === "meat" && !has("allergy")),
  );
  const avoid = exclusion ? Array.from(new Set(allergens)) : [];
  if (negativeHeat) {
    if (
      !uncertain &&
      !question &&
      avoid.length &&
      terms.every(
        (t) =>
          ["spicy", "no", "and", "without"].includes(t) || avoid.includes(t),
      ) &&
      terms.filter((t) => t === "no" || t === "without").length >= 2
    )
      return {
        language,
        message: "not spicy " + avoid.map((t) => "without " + t).join(" "),
      };
    uncertain = true;
  }
  if (has("yes") || (exclusion && !avoid.length)) uncertain = true;
  if (
    question &&
    (!["suggest", "track", "cart"].some(has) ||
      ["clear", "remove", "cancel", "change", "want"].some(has))
  )
    uncertain = true;
  if (has("no") && /(?:मत|never|not|\bmat\b)/.test(text)) uncertain = true;
  const limits: string[] = [];
  const quantities: string[] = [];
  for (const [i, n] of terms.entries()) {
    if (!/^\d+$/.test(n)) continue;
    const before = terms[i - 1] === "currency" ? i - 2 : i - 1;
    // A postposition belongs to the amount before it, never the next count.
    const left =
      !terms[before]?.startsWith("prefix") &&
      /^(\d+|rupees|minutes)$/.test(terms[before - 1])
        ? undefined
        : terms[before];
    const unit = terms[i + 1];
    const right = unit === "rupees" || unit === "minutes" ? terms[i + 2] : unit;
    const strict =
      left === "prefixUnder" || left === "under" || right === "under";
    const comparison = strict ? "under " : "within ";
    if (unit === "minutes") limits.push(comparison + n + " minutes");
    else if (
      unit === "rupees" ||
      terms[i - 1] === "currency" ||
      strict ||
      left === "prefixWithin" ||
      left === "within" ||
      right === "within"
    )
      limits.push(comparison + n);
    else quantities.push(n);
  }
  if (
    quantities.length > 1 ||
    (has("minutes") && !limits.some((l) => l.endsWith("minutes"))) ||
    ([
      "within",
      "under",
      "prefixWithin",
      "prefixUnder",
      "currency",
      "rupees",
    ].some(has) &&
      !limits.length)
  )
    uncertain = true;
  const control = new Set([
    "prefixUnder",
    "prefixWithin",
    "under",
    "within",
    "currency",
    "rupees",
    "minutes",
    "order",
    "want",
    "change",
    "suggest",
    "yes",
    "no",
    "without",
    "allergy",
    "and",
    "cart",
    "clear",
    "preview",
    "cancel",
    "track",
    "remove",
    "cheaper",
  ]);
  const items = terms.filter(
    (t) => !/^\d+$/.test(t) && !control.has(t) && !avoid.includes(t),
  );
  const exclusions = avoid.map((a) => "without " + a);
  // A second named food may be another allergy, even when we also
  // recognize a supported label. Don't turn the extra term into an order.
  if (
    has("allergy") &&
    items.length &&
    (!["order", "want", "suggest"].some(has) || has("and"))
  )
    uncertain = true;
  if (has("allergy") && (!avoid.length || uncertain))
    exclusions.push("allergic to unknown");
  const restrictions = [...limits, ...exclusions].join(" ");
  const criteria = [...items, restrictions].join(" ").trim();
  const count = quantities[0];
  const command = terms
    .filter((t) => !["change", "order", "suggest"].includes(t))
    .join(" ");
  // Commands that can clear state or enter cancellation may have no other intent.
  if (!uncertain) {
    if (/^(cart clear|clear cart)( change)?$/.test(terms.join(" ")))
      return { language, message: "clear cart" };
    if (command === "cart") return { language, message: "view cart" };
    if (
      command === "preview" ||
      command === "cart preview" ||
      command === "preview cart"
    )
      return { language, message: "preview order" };
    if (command === "cancel" && has("order"))
      return { language, message: "cancel order" };
    if (command === "track" || (!command && has("order") && has("suggest")))
      return { language, message: "track my order" };
    if (command === "cheaper")
      return { language, message: "something cheaper" };
    if (
      has("remove") &&
      !count &&
      !restrictions &&
      !has("cancel") &&
      !has("clear")
    )
      return { language, message: "remove " + (items.join(" ") || "it") };
    if (
      has("change") &&
      count &&
      !has("order") &&
      !has("want") &&
      !has("suggest") &&
      !items.length &&
      !restrictions
    )
      return { language, message: "make it " + count };
  }
  if (
    ["cancel", "clear", "remove", "track", "preview", "cart", "cheaper"].some(
      has,
    )
  )
    uncertain = true;
  if (has("change") && !has("order") && !has("want") && !has("suggest"))
    uncertain = true;
  if (
    has("no") &&
    has("order") &&
    !/\bno (peanuts?|nuts?|eggs?|milk|gluten|dairy|soy|shellfish)\b/.test(text)
  )
    uncertain = true;
  if (has("and") && !exclusion && items.length > 1 && !has("suggest"))
    uncertain = true;
  const action = has("suggest")
    ? "suggest"
    : has("order") || has("want") || count
      ? "order"
      : "";
  const canonical = [action, count, criteria].filter(Boolean).join(" ");
  return {
    language,
    message: canonical || "clarify",
    uncertain: uncertain || !canonical || canonical === "order",
  };
}
