/**
 * Биография Анны и мотивация блога.
 * Текст придуман на основе реальных данных Анны — без выдуманных фактов.
 */

import type { Lang } from "./i18n";

export const NAME_FULL = "Камышникова Анна Александровна";

/** Полная биография — команда /about, кнопка «О себе», текст в закреплённом посте канала. */
export function bio(lang: Lang | "other"): string {
  switch (lang) {
    case "en":
      return [
        "👩‍⚖️ About me",
        "",
        "My name is Anna Kamyshnikova. I was born on 15 March 2004 in Murmansk and have lived in Saint Petersburg for eight years.",
        "",
        "🎓 Education: higher legal education. In 2026 I graduated from the State University of Maritime and Inland Water Transport named after S. O. Makarov.",
        "",
        "💼 Experience:",
        "• Civil employee (non-staff investigator) in the Investigative Department of the Directorate of the Ministry of Internal Affairs of Russia for the Admiralteysky District of Saint Petersburg;",
        "• Head of the Chancellery of the Investigative Directorate of the Ministry of Internal Affairs of Russia for the Admiralteysky District of Saint Petersburg;",
        "• Chief specialist-expert of the legal support department of the Northwestern Territorial Administration of the Federal Agency for Fishery.",
        "",
        "❓ Why this blog:",
        "Most people don't need a courtroom — they need to understand what happened to them and what to do next. Legal help is often expensive, and the first hour of any case is the most important one. I started this blog to make the law understandable in plain language: what your rights are, which documents matter, what to write in a claim and how to protect yourself before signing anything.",
        "",
        "💬 I work with documents, claims and contracts — from a consultation to a full package of papers. Everything is done without legal jargon, and without promising a result that only a court can decide.",
      ].join("\n");
    case "es":
      return [
        "👩‍⚖️ Sobre mí",
        "",
        "Me llamo Anna Kamyshnikova. Nací el 15 de marzo de 2004 en Múrmansk y llevo ocho años viviendo en San Petersburgo.",
        "",
        "🎓 Formación: estudios superiores de Derecho. En 2026 me gradué en la Universidad Estatal de Transporte Marítimo y Marino S. O. Makarov.",
        "",
        "💼 Experiencia:",
        "• Empleada civil (investigadora no adscrita) en el Departamento de Investigación de la Dirección del Ministerio del Interior de Rusia para el distrito de Almirante de San Petersburgo;",
        "• Jefa de lacancelaría de la Dirección de Investigación del Ministerio del Interior de Rusia para el distrito de Almirante de San Petersburgo;",
        "• Especialista principal-experto del departamento de asesoramiento jurídico de la Administración Territorial Noroeste de la Agencia Federal de Pesca.",
        "",
        "❓ Por qué este blog:",
        "La mayoría de la gente no necesita un tribunal: necesita entender qué le ha pasado y qué hacer después. La asistencia jurídica suele ser cara, y la primera hora de un caso es la más importante. Empecé este blog para explicar el derecho en lenguaje claro: cuáles son tus derechos, qué documentos importan, cómo escribir una reclamación y cómo protegerte antes de firmar nada.",
        "",
        "💬 Trabajo con documentos, reclamaciones y contratos: desde una consulta hasta el paquete completo de papeles. Sin jerga legal y sin prometer un resultado que solo puede decidir un juez.",
      ].join("\n");
    case "zh":
      return [
        "👩‍⚖️ 关于我",
        "",
        "我叫安娜·卡梅什尼科娃，2004年3月15日出生于摩尔曼斯克，已在圣彼得堡生活八年。",
        "",
        "🎓 教育：高等教育，法律专业。2026年毕业于圣彼得堡国立海洋与内河运输大学（马卡洛夫命名）。",
        "",
        "💼 工作经历：",
        "• 俄罗斯联邦内务总局圣彼得堡海军区侦查处非编制侦查员；",
        "• 俄罗斯联邦内务总局圣彼得堡海军区侦查局办公室负责人；",
        "• 联邦渔业署西北地区管理局法律保障处首席专家。",
        "",
        "❓ 为什么做这个博客：",
        "大多数人不需要法庭，他们需要弄清楚发生了什么、下一步该怎么做。法律帮助往往很贵，而每个案件最初的一小时最重要。我开这个博客是为了用平常话讲清法律：你的权利是什么、哪些文件重要、投诉该怎么写、签字前如何保护自己。",
        "",
        "💬 我做文件、索赔和合同方面的服务：从一次咨询到完整材料包。不用法律术语，也不承诺只有法院才能决定的结果。",
      ].join("\n");
    case "ar":
      return [
        "👩‍⚖️ نبذة عني",
        "",
        "اسمي آنا كاميشنيكوفا. وُلدت في 15 مارس 2004 في مورمانسك، وأعيش في سانت بطرسبرغ منذ ثماني سنوات.",
        "",
        "🎓 التعليم: تعليم قانوني عالٍ. تخرجت عام 2026 من جامعة الدولة للنقل البحري والنهري س. أ. ماكاروف.",
        "",
        "💼 الخبرة:",
        "• موظفة مدنية (محققة غير مكلّفة) في قسم التحقيق بمديرية وزارة الداخلية في حي الأدمرال بسان بطرسبرغ؛",
        "• مسؤولة مكتب مدير قسم التحقيق بمديرية وزارة الداخلية في حي الأدمرال بسان بطرسبرغ؛",
        "• أخصائية رئيسية-خبيرة في قسم الدعم القانوني بالإدارة الإقليمية الشمالية الغربية للوكالة الفيدرالية للصيد في روسيا.",
        "",
        "❓ لماذا هذه المدونة:",
        "معظم الناس لا يحتاجون محكمة، بل يحتاجون فهم ما حدث وماذا يفعلون بعده. المساعدة القانونية مكلفة غالبًا، وأول ساعة في أي قضية هي الأهم. بدأت هذه المدونة لشرح القانون بلغة بسيطة: ما حقوقك، أي مستندات مهمة، كيف تكتب مطالبة، وكيف تحمي نفسك قبل التوقيع.",
        "",
        "💬 أعمل مع المستندات والمطالبات والعقود — من استشارة واحدة إلى حزمة كاملة من الأوراق. دون مصطلحات قانونية ودون وعد بنتيجة لا يقررها إلا القاضي.",
      ].join("\n");
    default:
      return [
        "👩‍⚖️ Обо мне",
        "",
        "Меня зовут Камышникова Анна Александровна. Родилась 15 марта 2004 года в городе Мурманске, на протяжении восьми лет живу в Санкт-Петербурге.",
        "",
        "🎓 Образование: высшее юридическое. В 2026 году окончила Государственный университет морского и речного флота имени С. О. Макарова.",
        "",
        "💼 Опыт работы:",
        "• вольнонаёмный сотрудник дознания УМВД России по Адмиралтейскому району города Санкт-Петербурга;",
        "• заведующая канцелярией Следственного управления УМВД России по Адмиралтейскому району города Санкт-Петербурга;",
        "• главный специалист-эксперт отдела правового обеспечения Северо-Западного территориального управления Федерального агентства по рыболовству.",
        "",
        "❓ Почему я веду этот блог:",
        "Большинству людей суд не нужен — им нужно понять, что с ними произошло и что делать дальше. Юридическая помощь часто стоит дорого, а самая важная часть любого дела — первый час. Я начала этот блог, чтобы объяснить право человеческим языком: какие у вас права, какие документы действительно важны, как правильно написать претензию и как защитить себя до того, как что-то подпишете.",
        "",
        "💬 Я работаю с документами, претензиями и договорами — от консультации до полного пакета бумаг. Без юридической каши и без обещаний результата, который может определить только суд.",
      ].join("\n");
  }
}

/** Короткая версия для приветствия при первом контакте. */
export function bioShort(lang: Lang | "other"): string {
  switch (lang) {
    case "en":
      return "I'm Anna Kamyshnikova — a lawyer from Saint Petersburg with higher legal education (State University of Maritime and Inland Water Transport named after S. O. Makarov, 2026) and work experience in the investigation structures of the Ministry of Internal Affairs of Russia and in legal support of the Federal Agency for Fishery. I explain the law in plain language and help with documents, claims and contracts.";
    case "es":
      return "Soy Anna Kamyshnikova, abogada de San Petersburgo con estudios superiores de Derecho (Universidad Estatal de Transporte Marítimo y Marino, 2026) y experiencia en las estructuras de investigación del Ministerio del Interior de Rusia y en el asesoramiento jurídico de la Agencia Federal de Pesca. Explico el derecho en lenguaje claro y ayudo con documentos, reclamaciones y contratos.";
    case "zh":
      return "我是安娜·卡梅什尼科娃，来自圣彼得堡的律师，拥有高等教育背景（2026年毕业于圣彼得堡国立海洋与内河运输大学），并在俄罗斯内务总局侦查系统及联邦渔业署法律保障部门工作过。我用平常话讲法律，帮助处理文件、索赔和合同。";
    case "ar":
      return "أنا آنا كاميشنيكوفا، محامية من سانت بطرسبرغ، بتعليم قانوني عالٍ (جامعة الدولة للنقل البحري والنهري 2026) وخبرة في هياكل التحقيق التابعة لوزارة الداخلية في روسيا وفي الدعم القانوني للوكالة الفيدرالية للصيد. أشرح القانون بلغة واضحة وأساعد في المستندات والمطالبات والعقود.";
    default:
      return "Меня зовут Камышникова Анна Александровна. Юрист из Санкт-Петербурга: высшее юридическое образование (Государственный университет морского и речного флота имени С. О. Макарова, 2026), опыт работы в следственных структурах УМВД России и в правовом обеспечении Федерального агентства по рыболовству. Объясняю право человеческим языком и помогаю с документами, претензиями и договорами.";
  }
}
