/**
 * Языки и переводы. Бот общается с клиентом на его языке.
 *
 * Поддерживаются: ru, be, en, de, fr, es, zh, ar.
 * Если язык не поддержан — отвечаем по-русски и предлагаем английский.
 */

export type Lang = "ru" | "be" | "en" | "de" | "fr" | "es" | "zh" | "ar";

export const SUPPORTED: Lang[] = ["ru", "be", "en", "de", "fr", "es", "zh", "ar"];

export const LANG_NAMES: Record<Lang, string> = {
  ru: "русский",
  be: "беларуская",
  en: "English",
  de: "Deutsch",
  fr: "français",
  es: "español",
  zh: "中文",
  ar: "العربية",
};

/** Реквизиты оплаты — только из переменных окружения. */
export function payConfig(): { phone: string; name: string; bank: string } {
  const phone =
    process.env.PAY_PHONE ||
    process.env.LEGAL_PAY_PHONE ||
    process.env["/legal/pay_phone"] ||
    "";
  const name =
    process.env.PAY_NAME ||
    process.env.LEGAL_PAY_NAME ||
    process.env["/legal/pay_name"] ||
    "";
  const bank =
    process.env.PAY_BANK ||
    process.env.LEGAL_PAY_BANK ||
    process.env["/legal/pay_bank"] ||
    "";
  return { phone: phone.trim(), name: name.trim(), bank: bank.trim() };
}

/** Точная формулировка оплаты: «Переведите {сумма} через СБП на номер ..., получатель ...». */
export function paymentLine(sum: number): string {
  const { phone, name } = payConfig();
  return `Переведите ${sum.toLocaleString("ru-RU")} ₽ через СБП на номер ${phone}, получатель ${name}`;
}

const RU_WORDS = ["напишите", "зарплату", "зарплата", "работ", "договор", "претензия", "жалоба", "банк", "счёт", "счет", "консультация", "помощь", "спасибо", "привет", "документ"];
const BE_WORDS = ["права", "дакумент", "дакументы", "кансультацыя", "калёк", "калек", "плацеж", "плацёж", "сумка", "дзяржава", "прыём", "прыёмная", "атрымаў", "атрымала", "атрымаць", "зарабляю", "работнік", "работніца", "праца", "падатковы", "дзяржаўны", "дзеянка", "трымальнік", "абавязковак", "спамойваць", "кабелі"];
const EN_WORDS = ["hello", "please", "contract", "payment", "help", "thanks", "question", "lawyer", "legal", "document", "consultation", "how much"];
const DE_WORDS = ["hallo", "bitte", "vertrag", "zahlung", "danke", "frage", "anwalt", "rechtsberatung", "dokument", "beratung", "wie viel"];
const FR_WORDS = ["bonjour", "merci", "contrat", "paiement", "aide", "question", "avocat", "juridique", "document", "consultation", "combien"];
const ES_WORDS = ["hola", "gracias", "por favor", "contrato", "consulta", "precio", "cuánto", "cuanto", "ayuda", "documento", "abogado"];
/** Языки, которых нет в списке интерфейса: определяем по словам и буквам. */
const IT_WORDS = ["avvocato", "legge", "datore di lavoro", "che cosa devo fare", "come posso", "documento", "consulenza", "mio contratto", "come fare", "grazie", "necessito"];
const PL_WORDS = ["pracodawca", "wynagrodzenie", "co mam zrobić", "jakie przepisy", "dokument", "konsultacja", "umowa", "dziękuję", "pozwolenie", "spór"];
const TR_WORDS = ["işveren", "ücret", "hangi kanun", "ne yapmalıyım", "danışmanlık", "belge", "sözleşme", "teşekkür", "başvuru", "dava"];
const UK_WORDS = ["привіт", "заява", "договір", "що", "якщо", "від", "для", "будь ласка", "документ", "робітник", "зарплата", "працюю"];

export type DetectResult = {
  lang: Lang | "other";
  confident: boolean;
  /** Язык вне списка интерфейса (it, pl, tr…), если он определён по словам и буквам. */
  detected?: string;
};

/**
 * Определение языка по тексту: по алфавиту и по типичным словам.
 * confident: true — уверенное определение, false — вероятное (нужен LLM-уточнитель).
 */
export function detectLanguage(text: string): DetectResult {
  const t = (text || "").trim();
  if (!t) return { lang: "other", confident: false };

  const cyr = (t.match(/[Ѐ-ӿ]/g) || []).length;
  const han = (t.match(/[一-鿿]/g) || []).length;
  const ara = (t.match(/[؀-ۿ]/g) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  const total = Math.max(1, cyr + han + ara + lat);

  if (han / total > 0.2) return { lang: "zh", confident: true };
  if (ara / total > 0.2) return { lang: "ar", confident: true };

  if (cyr / total > 0.3) {
    const low = t.toLowerCase();
    // Украинский — отличаем от русского и белорусского.
    if (UK_WORDS.some((w) => low.includes(w))) return { lang: "other", confident: true };
    // Белорусский: характерные слова и формы, а также буква «ў».
    const beHits = BE_WORDS.filter((w) => low.includes(w)).length;
    if (beHits > 0 || /[ў]/i.test(t)) return { lang: "be", confident: true };
    const ruHits = RU_WORDS.filter((w) => low.includes(w)).length;
    return { lang: "ru", confident: ruHits > 0 };
  }

  if (lat / total > 0.5) {
    const low = t.toLowerCase();
    // Языки вне списка интерфейса: ищем по словам и по характерным буквам.
    const itHits = IT_WORDS.filter((w) => low.includes(w)).length;
    const plHits = PL_WORDS.filter((w) => low.includes(w)).length;
    const trHits = TR_WORDS.filter((w) => low.includes(w)).length;
    if (trHits > 0 || /[ğış]/i.test(t)) return { lang: "other", confident: true, detected: "tr" };
    if (plHits > 0 || /[łżźę]/i.test(t)) return { lang: "other", confident: true, detected: "pl" };
    if (itHits > 0) return { lang: "other", confident: true, detected: "it" };
    const deHits = DE_WORDS.filter((w) => low.includes(w)).length;
    const frHits = FR_WORDS.filter((w) => low.includes(w)).length;
    const esHits = ES_WORDS.filter((w) => low.includes(w)).length;
    const enHits = EN_WORDS.filter((w) => low.includes(w)).length;
    if (deHits > enHits && deHits >= frHits) return { lang: "de", confident: deHits > 0 };
    if (frHits > enHits && frHits >= esHits) return { lang: "fr", confident: frHits > 0 };
    if (esHits > enHits) return { lang: "es", confident: esHits > 0 };
    if (enHits > 0) return { lang: "en", confident: true };
    return { lang: "en", confident: false };
  }

  return { lang: "other", confident: false };
}

type Dict = Record<string, string>;

const RU: Dict = {
  start: "Здравствуйте! Я Анна, юрист из Мурманска. Помогу с документами, претензиями и договорами.\n\nЧто нужно сделать? Выберите услугу ниже или напишите вопрос — отвечу по делу.",
  services: "Услуги и цены:",
  choose: "Выберите услугу:",
  order_created: "Заказ #{id} создан. Ответьте на вопросы по брифу — по одному сообщению на вопрос.",
  question: "Вопрос {n} из {total}:\n{q}",
  answers_done:
    "Спасибо, бриф собран. Сумма к оплате: {sum}.\n\n{pay}\n\nКод заказа: #{id}. После оплаты пришлите чек перевода или нажмите кнопку «Я оплатил» — сверю оплату и выдам чек.",
  paid_ok: "Оплата зафиксирована ✅ Спасибо! Чек ниже.",
  paid_not_found:
    "Пока не вижу оплату на {sum} в выписке.\n\nЕсли вы уже перевели — подождите пару минут и нажмите кнопку ещё раз, я проверю снова. Если что-то не так с переводом — пришлите чек перевода в чат, разберусь.",
  receipt: "Чек",
  disclaimer:
    "Юридическая помощь не гарантирует решение спора: результат зависит от фактов, документов и позиции другой стороны.",
  out_of_scope: "{msg}",
  unsupported_lang:
    "Понимаю вас. На данный момент я отвечаю по-русски или на английском. Продолжим на английском?",
  deadline: "Срок работы по заказу #{id} — до {date}. Если срочно — напишите, обсудим.",
  reminder:
    "⏳ Заказ #{id}: оплата пока не поступала.\n⚠️ Если сегодня не оплатите, завтра цена вырастет на {per} ₽ за каждый полный день ожидания. Сейчас к оплате — {sum}.\n\nОплатите по реквизитам выше — после оплаты нажмите «Я оплатил», и я выдам чек.",
  thanks_questions: "Ответьте на {n} вопросов по брифу — по одному сообщению на вопрос.",
  help:
    "Как это работает:\n1. Выбираете услугу.\n2. Отвечаете на 3–5 вопросов по брифу.\n3. Оплата по СБП, после оплаты я выдаю чек и веду работу по срокам.\n\nЕсли оплата не поступает в день заказа, к цене добавляется 3 000 ₽ за каждый полный день ожидания — сумму показываю сразу, без скрытых доплат. После оплаты сумма фиксируется.",
  no_order: "У вас пока нет заказов. Выберите услугу: /services",
  order_status: "Заказ #{id}\nУслуга: {service}\nСтатус: {status}\nСумма: {sum}",
  out_of_scope_intro: "Это не мой профиль, но подскажу, как найти нужного специалиста.",
  lang_menu: "Выберите язык общения. Я сама определяю язык вашего сообщения и отвечаю на нём.",
  lang_set: "Хорошо, общаемся на языке: {lang}. {help}",
  category_menu: "Выберите раздел:",
};

const BE: Dict = {
  start: "Вітаю! Я Анна, юрыстка з Мурманска. Дапамогу з дакументамі, прэтэнзіямі і дагаворамі.\n\nШто трэба зрабіць? Выберыце паслугу ніжэй ці напішыце пытанне — адкажу па сутках.",
  services: "Паслугі і цэны:",
  choose: "Выберыце паслугу:",
  order_created: "Заказ #{id} створаны. Адкажыце на пытанні брыфа — па адным паведамленні на пытанне.",
  question: "Пытанне {n} з {total}:\n{q}",
  answers_done:
    "Дзякуй, брыф сабраны. Сума да аплаты: {sum}.\n\n{pay}\n\nКод заказу: #{id}. Пасля аплаты дашліце чэк пераводу або націсніце кнопку «Я аплаціў» — зверыце аплату і выдам чэк.",
  paid_ok: "Аплата зафіксавана ✅ Дзякуй! Чэк ніжэй.",
  paid_not_found:
    "Пакуль не бачу аплату на {sum} у выпіске.\n\nКалі ўжо перапісалі — пачакайце пару хвілін і націсніце кнопку яшчэ раз. Калі нешта не так з пераводам — дашліце чэк пераводу ў чат.",
  receipt: "Чэк",
  disclaimer:
    "Юрыдычная дапамога не гарантуе вырашэння спрсу: вынік залежыць ад фактаў, дакументаў і пазіцыі другой баку.",
  out_of_scope: "{msg}",
  unsupported_lang:
    "Вас разумею. Зараз я адказваю па-руску або па-англійску. Працягваем па-англійску?",
  deadline: "Тэрмін па працы над заказам #{id} — да {date}. Калі тэрмінова — напішыце.",
  reminder:
    "⏳ Заказ #{id}: аплата пакуль не паступіла.\nЦэна вырасла на {per} ₽ за кожныя суткі чакання і зараз складае {sum}.\n\nАплаціце па рэквізітах вышэй — пасля аплаты націсніце «Я аплаціў», і я выдам чэк.",
  thanks_questions: "Адкажыце на {n} пытанняў па брыфу — па адным паведамленні на пытанне.",
  help:
    "Як гэта працуе:\n1. Выбіраеце паслугу.\n2. Адказваеце на 3–5 пытанняў па брыфу.\n3. Аплата па СБП, пасля аплаты я выдаю чэк і вяду працу па тэрмінах.\n\nКалі аплата не паступае ў дзень заказу, да цаны дадаецца 3 000 ₽ за кожны поўны дзень чакання — суму паказваю адразу. Пасля аплаты сума фіксуецца.",
  no_order: "У вас пакуль няма заказаў. Выберыце паслугу: /services",
  order_status: "Заказ #{id}\nПаслуга: {service}\nСтатус: {status}\nСума: {sum}",
  out_of_scope_intro: "Гэта не мой профіль, але падкажу, як знайсці патрэбнага спецыяліста.",
  lang_menu: "Выберыце мову размовы. Я сама вызначаю мову вашага паведамлення і адказваю на ёй.",
  lang_set: "Добра, размаўляем на мове: {lang}. {help}",
  category_menu: "Выберыце раздзел:",
};

const EN: Dict = {
  start:
    "Hello! I'm Anna, a lawyer based in Murmansk. I help with documents, claims and contracts.\n\nWhat do you need? Pick a service below or just ask your question — I'll answer directly.",
  services: "Services and prices:",
  choose: "Choose a service:",
  order_created: "Order #{id} created. Please answer the brief questions — one message per question.",
  question: "Question {n} of {total}:\n{q}",
  answers_done:
    "Thanks, the brief is complete. Amount to pay: {sum}.\n\n{pay}\n\nOrder code: #{id}. After payment send the transfer receipt or press “I have paid” — I'll check it and issue the receipt.",
  paid_ok: "Payment recorded ✅ Thank you! Your receipt is below.",
  paid_not_found:
    "I can't see a payment of {sum} in the statement yet.\n\nIf you already transferred it, wait a couple of minutes and press the button again — I'll check again. If something went wrong with the transfer, send the payment receipt here and I'll look into it.",
  receipt: "Receipt",
  disclaimer:
    "Legal assistance does not guarantee the outcome of a dispute: the result depends on the facts, documents and the other party's position.",
  out_of_scope: "{msg}",
  unsupported_lang: "I understand you. Right now I reply in Russian or English. Shall we continue in English?",
  deadline: "Work deadline for order #{id} — {date}. If it is urgent, write to me and we'll discuss.",
  reminder:
    "⏳ Order #{id}: payment hasn't come through yet.\nThe price goes up by {per} ₽ for each full day of waiting and is now {sum}.\n\nPay using the details above — then press “I have paid” and I'll issue the receipt.",
  thanks_questions: "Answer {n} brief questions — one message per question.",
  help:
    "How it works:\n1. You pick a service.\n2. You answer 3–5 brief questions.\n3. You pay by SBP (Russian bank transfer); after payment I issue the receipt and track the deadlines.\n\nIf payment doesn't arrive on the order day, the price grows by 3,000 ₽ for each full day of waiting — I always show the full total upfront. Once paid, the amount is fixed.",
  no_order: "You have no orders yet. Choose a service: /services",
  order_status: "Order #{id}\nService: {service}\nStatus: {status}\nAmount: {sum}",
  out_of_scope_intro: "This isn't my area of practice, but I'll help you find the right specialist.",
  lang_menu: "Choose your language. I detect the language of your message myself and reply in it.",
  lang_set: "Sure, we'll talk in {lang}. {help}",
  category_menu: "Choose a section:",
};

const DE: Dict = {
  start:
    "Hallo! Ich bin Anna, Juristin aus Murmansk. Ich helfe bei Dokumenten, Forderungen und Verträgen.\n\nWas brauchen Sie? Wählen Sie unten eine Leistung oder schreiben Sie Ihre Frage — ich antworte direkt.",
  services: "Leistungen und Preise:",
  choose: "Wählen Sie eine Leistung:",
  order_created: "Auftrag #{id} angelegt. Bitte beantworten Sie die Fragen — eine Nachricht pro Frage.",
  question: "Frage {n} von {total}:\n{q}",
  answers_done:
    "Danke, das Briefing ist fertig. Zu zahlender Betrag: {sum}.\n\n{pay}\n\nAuftragsnummer: #{id}. Senden Sie nach der Zahlung den Überweisungsbeleg oder drücken Sie auf „Ich habe bezahlt“ — ich prüfe und stelle die Rechnung aus.",
  paid_ok: "Zahlung erfasst ✅ Danke! Die Rechnung folgt.",
  paid_not_found:
    "Ich sehe noch keine Zahlung über {sum} im Kontoauszug.\n\nWenn Sie bereits überwiesen haben, warten Sie ein paar Minuten und drücken Sie erneut. Wenn etwas nicht stimmt, senden Sie den Überweisungsbeleg hier.",
  receipt: "Rechnung",
  disclaimer:
    "Rechtsberatung garantiert nicht den Ausgang eines Streitfalls: Das Ergebnis hängt von den Tatsachen, Unterlagen und der Position der Gegenseite ab.",
  out_of_scope: "{msg}",
  unsupported_lang: "Verstanden. Derzeit antworte ich auf Russisch oder Englisch. Soll ich auf Englisch fortfahren?",
  deadline: "Frist für Auftrag #{id} — bis {date}. Wenn es eilig ist, schreiben Sie mir.",
  reminder:
    "⏳ Auftrag #{id}: Die Zahlung ist noch nicht eingegangen.\nDer Preis steigt um {per} ₽ pro vollem Warte-Tag und beträgt jetzt {sum}.\n\nBitte überweisen Sie — danach drücken Sie „Ich habe bezahlt“, und ich stelle die Rechnung aus.",
  thanks_questions: "Beantworten Sie {n} Fragen — eine Nachricht pro Frage.",
  help:
    "So läuft es ab:\n1. Sie wählen eine Leistung.\n2. Sie beantworten 3–5 Fragen.\n3. Sie zahlen per SBP; danach stelle ich die Rechnung aus und verfolge die Fristen.\n\nKommt die Zahlung am Auftragstag nicht, steigt der Preis um 3.000 ₽ je vollem Warte-Tag. Ich zeige den Gesamtbetrag immer sofort an. Nach Zahlung ist der Betrag fix.",
  no_order: "Sie haben noch keine Aufträge. Wählen Sie eine Leistung: /services",
  order_status: "Auftrag #{id}\nLeistung: {service}\nStatus: {status}\nBetrag: {sum}",
  out_of_scope_intro: "Das ist nicht mein Schwerpunkt, aber ich helfe Ihnen, den passenden Spezialisten zu finden.",
  lang_menu: "Wählen Sie Ihre Sprache. Ich erkenne die Sprache Ihrer Nachricht selbst und antworte darauf.",
  lang_set: "Gut, wir sprechen {lang}. {help}",
  category_menu: "Wählen Sie einen Bereich:",
};

const FR: Dict = {
  start:
    "Bonjour ! Je suis Anna, avocate basée à Mourmansk. J'aide avec les documents, les mises en demeure et les contrats.\n\nQue souhaitez-vous ? Choisissez un service ci-dessous ou posez votre question — je réponds directement.",
  services: "Services et tarifs :",
  choose: "Choisissez un service :",
  order_created: "Commande #{id} créée. Répondez aux questions du brief — un message par question.",
  question: "Question {n} sur {total} :\n{q}",
  answers_done:
    "Merci, le brief est prêt. Montant à payer : {sum}.\n\n{pay}\n\nCode de commande : #{id}. Après paiement, envoyez le justificatif ou appuyez sur « J'ai payé » — je vérifie et j'émets le reçu.",
  paid_ok: "Paiement enregistré ✅ Merci ! Votre reçu ci-dessous.",
  paid_not_found:
    "Je ne vois pas encore de paiement de {sum} sur le relevé.\n\nSi vous avez déjà viré, attendez quelques minutes et appuyez de nouveau. Si le virement a échoué, envoyez le justificatif ici.",
  receipt: "Reçu",
  disclaimer:
    "L'assistance juridique ne garantit pas l'issue d'un litige : le résultat dépend des faits, des documents et de la position de la partie adverse.",
  out_of_scope: "{msg}",
  unsupported_lang: "Je vous comprends. Pour l'instant je réponds en russe ou en anglais. Continuer en anglais ?",
  deadline: "Délai de traitement de la commande #{id} — jusqu'au {date}. Si c'est urgent, écrivez-moi.",
  reminder:
    "⏳ Commande #{id} : le paiement n'est pas encore parvenu.\nLe prix augmente de {per} ₽ par jour d'attente complet et est maintenant de {sum}.\n\nPayez avec les coordonnées ci-dessus, puis appuyez sur « J'ai payé ».",
  thanks_questions: "Répondez à {n} questions — un message par question.",
  help:
    "Comment ça marche :\n1. Vous choisissez un service.\n2. Vous répondez à 3–5 questions.\n3. Vous payez par SBP ; je'émets le reçu et suis les délais.\n\nSi le paiement n'arrive pas le jour de la commande, le prix augmente de 3 000 ₽ par jour d'attente complet ; j'affiche toujours le montant total. Après paiement, le montant est ferme.",
  no_order: "Vous n'avez pas encore de commande. Choisissez un service : /services",
  order_status: "Commande #{id}\nService : {service}\nStatut : {status}\nMontant : {sum}",
  out_of_scope_intro: "Ce n'est pas mon domaine, mais je vous aiderai à trouver le bon spécialiste.",
  lang_menu: "Choisissez votre langue. Je détecte moi-même la langue de votre message et j'y réponds.",
  lang_set: "D'accord, nous parlons {lang}. {help}",
  category_menu: "Choisissez une rubrique :",
};

const ES: Dict = {
  start:
    "¡Hola! Soy Anna, abogada de Múrmansk. Ayudo con documentos, reclamaciones y contratos.\n\n¿Qué necesitas? Elige un servicio abajo o escribe tu pregunta — responderé directamente.",
  services: "Servicios y precios:",
  choose: "Elige un servicio:",
  order_created: "Pedido #{id} creado. Responde a las preguntas del cuestionario — un mensaje por pregunta.",
  question: "Pregunta {n} de {total}:\n{q}",
  answers_done:
    "Gracias, el cuestionario está completo. Importe a pagar: {sum}.\n\n{pay}\n\nCódigo del pedido: #{id}. Tras el pago envía el justificante o pulsa «He pagado» — lo compruebo y emito el recibo.",
  paid_ok: "Pago registrado ✅ ¡Gracias! Tienes el recibo abajo.",
  paid_not_found:
    "Todavía no veo un pago de {sum} en el extracto.\n\nSi ya has pagado, espera un par de minutos y pulsa el botón otra vez. Si algo falló en la transferencia, envíame el justificante y lo reviso.",
  receipt: "Recibo",
  disclaimer:
    "La asistencia jurídica no garantiza el resultado de una disputa: depende de los hechos, los documentos y la posición de la otra parte.",
  out_of_scope: "{msg}",
  unsupported_lang: "Te entiendo. Ahora respondo en ruso o en inglés. ¿Continuamos en inglés?",
  deadline: "Fecha límite del pedido #{id} — {date}. Si es urgente, escríbeme y lo vemos.",
  reminder:
    "⏳ Pedido #{id}: el pago aún no ha llegado.\nEl precio sube 3.000 ₽ por cada día completo de espera y ahora es {sum}.\n\nPaga con los datos de arriba y pulsa «He pagado» para que emita el recibo.",
  thanks_questions: "Responde {n} preguntas del cuestionario — un mensaje por pregunta.",
  help:
    "Cómo funciona:\n1. Eliges un servicio.\n2. Respondes 3–5 preguntas.\n3. Pagas por SBP; tras el pago emito el recibo y controlo los plazos.\n\nSi el pago no llega el día del pedido, el precio sube 3.000 ₽ por cada día completo de espera; siempre muestro el total. Una vez pagado, el importe queda fijo.",
  no_order: "Todavía no tienes pedidos. Elige un servicio: /services",
  order_status: "Pedido #{id}\nServicio: {service}\nEstado: {status}\nImporte: {sum}",
  out_of_scope_intro: "Esto no es mi especialidad, pero te ayudo a encontrar al profesional adecuado.",
  lang_menu: "Elige tu idioma. Detecto yo mismo el idioma de tu mensaje y respondo en él.",
  lang_set: "Vale, hablamos en {lang}. {help}",
  category_menu: "Elige una sección:",
};

const ZH: Dict = {
  start: "您好！我是安娜，来自摩尔曼斯克的律师。我可以协助处理文件、索赔和合同。\n\n您需要什么？可以在下面选择服务，或直接提出问题——我会直接回答。",
  services: "服务与价格：",
  choose: "请选择服务：",
  order_created: "订单 #{id} 已创建。请回答问卷问题——每条消息回答一个问题。",
  question: "问题 {n}/{total}：\n{q}",
  answers_done:
    "感谢您，问卷已完成。需要支付的金额：{sum}。\n\n{pay}\n\n订单编号：#{id}。付款后请发送转账凭证，或点击“我已付款”——我会核对并开具收据。",
  paid_ok: "已确认付款 ✅ 谢谢！收据如下。",
  paid_not_found:
    "目前在流水里还没看到 {sum} 的款项。\n\n如果您已经转账，请等几分钟后再点一次按钮，我会重新核对。如果转账出了问题，请把转账凭证发给我，我来查。",
  receipt: "收据",
  disclaimer: "法律服务不保证纠纷的解决结果：结果取决于事实、证据以及对方的立场。",
  out_of_scope: "{msg}",
  unsupported_lang: "明白了。我目前用俄语或英语回复。我们用英语继续吗？",
  deadline: "订单 #{id} 的完成期限为 {date}。如果紧急，请告诉我。",
  reminder:
    "⏳ 订单 #{id}：尚未收到付款。\n每等待一整天价格增加 3,000 ₽，目前为 {sum}。\n\n请按上面的信息付款，然后点击“我已付款”，我会开具收据。",
  thanks_questions: "请回答 {n} 个问卷问题——每条消息回答一个问题。",
  help:
    "流程：\n1. 选择服务。\n2. 回答 3–5 个问卷问题。\n3. 通过 SBP 银行转账付款；付款后我开具收据并跟进期限。\n\n如果当天未付款，每等待一整天价格增加 3,000 ₽，我会提前显示完整金额。付款后金额固定。",
  no_order: "您还没有订单。选择服务：/services",
  order_status: "订单 #{id}\n服务：{service}\n状态：{status}\n金额：{sum}",
  out_of_scope_intro: "这不是我的专长，但我可以帮您找到合适的专业人士。",
  lang_menu: "请选择交流语言。我会自动识别您消息的语言并用该语言回复。",
  lang_set: "好的，我们用{lang}交流。{help}",
  category_menu: "请选择类别：",
};

const AR: Dict = {
  start:
    "مرحبًا! أنا Anna، محامية من مورمانسك. أساعد في المستندات والمطالبات والعقود.\n\nما الذي تحتاجه؟ اختر خدمة من الأسفل أو اكتب سؤالك وسأجيبك مباشرة.",
  services: "الخدمات والأسعار:",
  choose: "اختر خدمة:",
  order_created: "تم إنشاء الطلب #{id}. أجب عن أسئلة الاستبيان — رسالة واحدة لكل سؤال.",
  question: "السؤال {n} من {total}:\n{q}",
  answers_done:
    "شكرًا، تم استكمال الاستبيان. المبلغ المستحق: {sum}.\n\n{pay}\n\nرمز الطلب: #{id}. بعد الدفع أرسل إيصال التحويل أو اضغط «لقد دفعت» — سأتحقق وأصدر الإيصال.",
  paid_ok: "تم تسجيل الدفع ✅ شكرًا! الإيصال أدناه.",
  paid_not_found:
    "لم أجد دفعة بقيمة {sum} في الكشف بعد.\n\nإذا كنت قد حوّلت بالفعل، انتظر بضع دقائق واضغط الزر مرة أخرى. وإذا واجهت مشكلة في التحويل، أرسل إيصال التحويل وسأتحقق منه.",
  receipt: "إيصال",
  disclaimer: "المساعدة القانونية لا تضمن حل النزاع: النتيجة تعتمد على الوقائع والمستندات وموقف الطرف الآخر.",
  out_of_scope: "{msg}",
  unsupported_lang: "فهمت. أجيب حاليًا بالروسية أو الإنجليزية. هل نكمل بالإنجليزية؟",
  deadline: "الموعد النهائي للطلب #{id} — {date}. إن كان عاجلًا فاكتب لي.",
  reminder:
    "⏳ الطلب #{id}: لم تصل الدفعة بعد.\nيرتفع السعر بمقدار 3,000 ₽ عن كل يوم انتظار كامل، والسعر الآن {sum}.\n\nادفع بالبيانات أعلاه ثم اضغط «لقد دفعت» وسأصدر الإيصال.",
  thanks_questions: "أجب عن {n} أسئلة في الاستبيان — رسالة واحدة لكل سؤال.",
  help:
    "كيف يعمل:\n1. تختار الخدمة.\n2. تجيب عن 3–5 أسئلة.\n3. تدفع عبر SBP؛ بعد الدفع أُصدر الإيصال وأتابع المواعيد.\n\nإذا لم تصل الدفعة في يوم الطلب، يرتفع السعر 3,000 ₽ عن كل يوم انتظار كامل، وأعرض دائمًا المبلغ الكامل. بعد الدفع يتثبت المبلغ.",
  no_order: "لا توجد لديك طلبات بعد. اختر خدمة: /services",
  order_status: "الطلب #{id}\nالخدمة: {service}\nالحالة: {status}\nالمبلغ: {sum}",
  out_of_scope_intro: "هذا ليس تخصصي، لكنني أساعدك في العثور على المحترف المناسب.",
  lang_menu: "اختر لغة المحادثة. أكتشف لغة رسالتك بنفسي وأجيب بها.",
  lang_set: "حسنًا، سنتحدث بـ{lang}. {help}",
  category_menu: "اختر القسم:",
};

const DICTS: Record<Lang, Dict> = { ru: RU, be: BE, en: EN, de: DE, fr: FR, es: ES, zh: ZH, ar: AR };

/** Перевод строки по ключу; неизвестный ключ или язык → русский. */
export function t(lang: Lang | "other", key: string, vars: Record<string, string | number> = {}): string {
  const dict = DICTS[lang as Lang] || RU;
  let s = dict[key] ?? RU[key] ?? key;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** Ответ для неподдерживаемого языка: по-русски + предложение перейти на английский. */
export function unsupportedLangReply(text: string): string {
  return `${RU.unsupported_lang}\n\n${text}`;
}

/** Тексты-ответы на неподдерживаемые типы сообщений — на языке клиента. */
export const UNSUPPORTED_REPLIES: Record<Lang, Record<string, string>> = {
  ru: {
    sticker: "Стикер получила 🙂 Расскажите текстом, что нужно сделать — и я возьмусь.",
    location: "Ссылку на геолокацию вижу. Опишите текстом задачу — так я быстрее пойму.",
    contact: "Контакт получил. Опишите текстом задачу.",
    unknown: "Сообщение получила, но не поняла формат. Напишите задачу обычным текстом.",
  },
  be: {
    sticker: "Стыкер атрымала 🙂 Апшыце тэкстам, што трэба зрабіць.",
    location: "Спасылку на геапазіцыю бачу. Апшыце тэкстам заданчу.",
    contact: "Кантакт атрымала. Апшыце тэкстам заданчу.",
    unknown: "Паведамленне атрымала, але не зразумела фармат. Напішыце заданчу звычайным тэкстам.",
  },
  en: {
    sticker: "Got the sticker 🙂 Just describe what you need in text and I'll take it from there.",
    location: "I can see the location link. Please describe your task in text so I understand it faster.",
    contact: "Got the contact. Please describe your task in text.",
    unknown: "I got your message but couldn't read the format. Please write your task as plain text.",
  },
  de: {
    sticker: "Sticker erhalten 🙂 Beschreiben Sie kurz, was Sie brauchen, und ich übernehme.",
    location: "Ich sehe den Standort-Link. Bitte beschreiben Sie Ihr Anliegen in Text.",
    contact: "Kontakt erhalten. Bitte beschreiben Sie Ihr Anliegen in Text.",
    unknown: "Nachricht erhalten, Format nicht erkannt. Bitte schreiben Sie Ihr Anliegen als Text.",
  },
  fr: {
    sticker: "Sticker reçu 🙂 Décrivez votre demande en quelques mots et je m'en occupe.",
    location: "Je vois le lien de géolocalisation. Décrivez votre demande en texte.",
    contact: "Contact reçu. Décrivez votre demande en texte.",
    unknown: "Message reçu, format non compris. Écrivez votre demande en texte simple.",
  },
  es: {
    sticker: "Recibí el sticker 🙂 Cuéntame por texto qué necesitas y me pongo.",
    location: "Veo el enlace de geolocalización. Describe tu tarea por texto.",
    contact: "Recibí el contacto. Describe tu tarea por texto.",
    unknown: "Recibí tu mensaje, pero no entendí el formato. Escribe tu tarea en texto normal.",
  },
  zh: {
    sticker: "收到贴图 🙂 请用文字说明需求，我来处理。",
    location: "我看到定位链接。请用文字描述您的需求。",
    contact: "已收到联系人信息。请用文字描述需求。",
    unknown: "收到消息，但没看懂格式。请用普通文字写下您的需求。",
  },
  ar: {
    sticker: "استلمت الملصق 🙂 اكتب لي طلبك نصًا وسأتولى الأمر.",
    location: "أرى رابط الموقع. اكتب لي طلبك نصًا.",
    contact: "استلمت جهة الاتصال. اكتب لي طلبك نصًا.",
    unknown: "استلمت رسالتك لكنني لم أفهم الصيغة. اكتب طلبك كنص عادي.",
  },
};

export function replyForKind(lang: Lang | "other", kind: string): string {
  const dict = UNSUPPORTED_REPLIES[lang as Lang] || UNSUPPORTED_REPLIES.ru;
  return dict[kind] || dict.unknown;
}

/** Название языка для сообщения о неподдерживаемом языке. */
export function langLabel(lang: Lang | "other"): string {
  return LANG_NAMES[lang as Lang] || "русский";
}
