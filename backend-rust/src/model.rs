use serde::{Deserialize, Serialize};
use tiberius::Row;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub account_number: i64,
    pub name: String,
    pub bank: String,
    pub posted: i64,
    pub reserved: i64,
    pub available: i64,
}

impl From<Row> for Account {
    fn from(row: Row) -> Self {
        let posted = row.get::<i64, _>(4).expect("posted");
        let reserved = row.get::<i64, _>(5).expect("reserved");
        Self {
            id: row.get::<&str, _>(0).expect("id").to_owned(),
            account_number: row.get(1).expect("account number"),
            name: row.get::<&str, _>(2).expect("customer name").to_owned(),
            bank: row.get::<&str, _>(3).expect("bank side").to_owned(),
            posted,
            reserved,
            available: posted - reserved,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAccount {
    pub name: String,
    pub starting_amount: i64,
    pub bank: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTransfer {
    pub amount: i64,
    pub mode: String,
    pub from_account: i64,
    pub to_account: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RailReport {
    pub id: Uuid,
    pub amount: i64,
    pub state: String,
    pub from_bank: String,
    pub to_bank: String,
}
