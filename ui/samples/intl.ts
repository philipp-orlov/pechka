const day = Temporal.PlainDate.from("2026-12-25");
console.log(day.add({ months: 2 }).toString(), day.dayOfWeek);

const price = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
console.log(price.format(1234.5));

const list = new Intl.ListFormat("en", { type: "conjunction" });
console.log(list.format(["birch", "oak", "alder"]));
