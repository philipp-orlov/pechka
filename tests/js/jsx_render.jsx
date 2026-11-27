/** @jsxImportSource ./jsx_rt */
const Row = ({ name, n }) => <tr><td>{name}</td><td>{n}</td></tr>;
const Table = ({ rows }) => (
    <table border="1" data-count={rows.length}>
        {rows.map(([name, n]) => <Row key={name} name={name} n={n} />)}
    </table>
);
const page = (
    <>
        <h1>Scores &amp; ranks</h1>
        <Table rows={[['ann', 3], ['bob', 5]]} />
        <p hidden>
            two
            lines
        </p>
    </>
);
console.log(String(page));
console.log(page.key, <i key="k" />.key);
