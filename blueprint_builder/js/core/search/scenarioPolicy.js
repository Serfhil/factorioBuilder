"use strict";

// Только данные профиля пересекают границу Worker. Исполнители и проверки
// берутся из ядра, импорт проекта не загружает исполняемый код.
const scenarioProfiles={
  se:{title:"Space Exploration",space:true,multipleBeacons:false},
  vanilla:{title:"Базовая игра",space:false,multipleBeacons:true},
  custom:{title:"Другой набор модов",space:false,multipleBeacons:false}
};

function scenarioEnabled(plan,id) {
  if (!plan?.eda && factoryScenarios[4].some(s=>s.edaOnly && s.id===id)) return false;
  const disabled=plan?.policy?.disabled;
  if (!disabled?.length) return true;
  if (disabled.includes(id)) return false;
  return !Object.values(factoryScenarios).some(group=>group.some(s=>s.id===id &&
    Object.values(s.requires||{}).some(parent=>disabled.includes(parent))));
}

function scenarioPolicy(settings={}) {
  if (!settings || typeof settings!=="object" || Array.isArray(settings)) throw Error("Некорректные настройки сценариев.");
  const {profile="se",disabled=[]}=settings;
  if (typeof profile!=="string" || !Object.hasOwn(scenarioProfiles,profile)) throw Error("Неизвестный профиль модов.");
  const preset=scenarioProfiles[profile];
  const optional=Object.values(factoryScenarios).flat().filter(s=>!["base","manual"].includes(s.id));
  if (!Array.isArray(disabled) || disabled.some(id=>!optional.some(s=>s.id===id)))
    throw Error("Отключать можно только дополнительные сценарии построителя.");
  const policy={profile,disabled:optional.map(s=>s.id).filter(id=>disabled.includes(id))};
  if (settings.compactBlocks!==undefined && typeof settings.compactBlocks!=="boolean")
    throw Error("Проверьте настройку минимума сундуков.");
  // Сохраняем и явное отключение при передаче в Worker и экспорте проекта.
  if (settings.eda===true) policy.compactBlocks=settings.compactBlocks ?? true;
  for (const key of ["space","multipleBeacons"]) {
    policy[key]=profile==="custom" && Object.hasOwn(settings,key)?settings[key]:preset[key];
    if (typeof policy[key]!=="boolean") throw Error("Проверьте правила профиля модов.");
  }
  policy.priorities=validatePriorities(settings.priorities,settings.eda===true);
  return policy;
}

function requestedBeacons(request,plan) {
  if (!request) return 0;
  const n=request.count===undefined?1:request.count;
  if (!plan.policy?.multipleBeacons && n!==0 && n!==1)
    throw Error("Количество маяков должно быть равно 0 или 1");
  if (!Number.isSafeInteger(n) || n<0) throw Error("Нужно целое неотрицательное количество маяков");
  return n;
}
