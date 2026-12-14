use bb8::Pool;
use bb8_tiberius::ConnectionManager;
use serde_json::{Value, json};
use tiberius::Row;
use uuid::Uuid;

use crate::model::{Account, NewAccount, NewTransfer, RailReport};

pub type Db = Pool<ConnectionManager>;
pub type DbError = Box<dyn std::error::Error + Send + Sync>;

const ACCOUNT: &str =
    "SELECT Id,AccountNumber,CustomerName,BankSide,Posted,Reserved FROM dbo.Accounts";
const TRANSFER: &str = "SELECT t.Id,t.Amount,t.Mode,t.State,t.Restored,
     CONVERT(varchar(33),t.CreatedAt,126)+'Z',CONVERT(varchar(33),t.Deadline,126)+'Z',
     o.State,t.FromId,t.ToId,a.AccountNumber,b.AccountNumber,a.BankSide,b.BankSide
     FROM dbo.Transfers t JOIN dbo.Outbox o ON t.Id=o.TransferId
     JOIN dbo.Accounts a ON a.Id=t.FromId JOIN dbo.Accounts b ON b.Id=t.ToId";

fn transfer(r: Row) -> Value {
    json!({
        "id": r.get::<Uuid,_>(0), "amount": r.get::<i64,_>(1), "mode": r.get::<&str,_>(2),
        "state": r.get::<&str,_>(3), "restored": r.get::<bool,_>(4), "createdAt": r.get::<&str,_>(5),
        "deadline": r.get::<&str,_>(6), "dispatch": r.get::<&str,_>(7), "fromId": r.get::<&str,_>(8),
        "toId": r.get::<&str,_>(9), "fromAccount": r.get::<i64,_>(10), "toAccount": r.get::<i64,_>(11),
        "fromBank": r.get::<&str,_>(12), "toBank": r.get::<&str,_>(13)
    })
}

pub async fn account(db: &Db, number: i64, owner: &str) -> Result<Option<Account>, DbError> {
    Ok(db
        .get()
        .await?
        .query(
            format!("{ACCOUNT} WHERE AccountNumber=@P1 AND OwnerKey=@P2"),
            &[&number, &owner],
        )
        .await?
        .into_row()
        .await?
        .map(Account::from))
}

pub async fn accounts(
    db: &Db,
    after: i64,
    size: i32,
    owner: &str,
) -> Result<Vec<Account>, DbError> {
    Ok(db.get().await?
        .query(format!("{ACCOUNT} WHERE OwnerKey=@P3 AND AccountNumber>@P1 ORDER BY AccountNumber OFFSET 0 ROWS FETCH NEXT @P2 ROWS ONLY"),
            &[&after,&size,&owner])
        .await?.into_first_result().await?.into_iter().map(Account::from).collect())
}

pub async fn insert_account(db: &Db, a: NewAccount, owner: &str) -> Result<Account, DbError> {
    let id = Uuid::new_v4().simple().to_string()[..16].to_owned();
    Ok(db.get().await?.query(
        "INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,OwnerKey)
         OUTPUT inserted.Id,inserted.AccountNumber,inserted.CustomerName,inserted.BankSide,inserted.Posted,inserted.Reserved
         VALUES(@P1,@P2,NEXT VALUE FOR dbo.AccountNumberSequence,@P3,@P4,@P5)",
        &[&id,&a.starting_amount,&a.name,&a.bank,&owner]).await?.into_row().await?
        .ok_or("Account creation returned no row")?.into())
}

pub async fn find(
    db: &Db,
    id: Uuid,
    owner: &str,
    source_only: bool,
) -> Result<Option<Value>, DbError> {
    Ok(db
        .get()
        .await?
        .query(
            format!("{TRANSFER} WHERE t.Id=@P1 AND (a.OwnerKey=@P2 OR (@P3=0 AND b.OwnerKey=@P2))"),
            &[&id, &owner, &source_only],
        )
        .await?
        .into_row()
        .await?
        .map(transfer))
}

pub async fn dashboard(db: &Db, owner: &str, include_journal: bool) -> Result<Value, DbError> {
    let mut conn = db.get().await?;
    let accounts: Vec<Account> = conn
        .query(
            format!("{ACCOUNT} WHERE OwnerKey=@P1 ORDER BY AccountNumber"),
            &[&owner],
        )
        .await?
        .into_first_result()
        .await?
        .into_iter()
        .map(Account::from)
        .collect();
    let transfers: Vec<_> = conn
        .query(format!(
            "{TRANSFER} WHERE a.OwnerKey=@P1 OR b.OwnerKey=@P1 ORDER BY t.CreatedAt DESC OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY"
        ), &[&owner])
        .await?
        .into_first_result()
        .await?
        .into_iter()
        .map(transfer)
        .collect();
    if !include_journal {
        return Ok(json!({"accounts":accounts,"transfers":transfers}));
    }
    let journal: Vec<_> = conn
        .query(
            "SELECT TOP (100) j.TransferId,j.Kind,j.Debit,j.Credit,j.Amount
         FROM dbo.Journal j JOIN dbo.Transfers t ON t.Id=j.TransferId
         JOIN dbo.Accounts a ON a.Id=t.FromId JOIN dbo.Accounts b ON b.Id=t.ToId
         WHERE (a.OwnerKey=@P1 AND j.Kind IN ('Settlement','ReturnCredit'))
            OR (b.OwnerKey=@P1 AND j.Kind IN ('Incoming','ReturnDebit'))
         ORDER BY j.Number DESC",
            &[&owner],
        )
        .await?
        .into_first_result()
        .await?
        .into_iter()
        .map(|r| {
            json!({"transferId":r.get::<Uuid,_>(0),"kind":r.get::<&str,_>(1),
            "debit":r.get::<&str,_>(2),"credit":r.get::<&str,_>(3),"amount":r.get::<i64,_>(4)})
        })
        .collect();
    Ok(json!({"accounts":accounts,"transfers":transfers,"journal":journal}))
}

pub enum Creation {
    Accepted(Uuid, bool),
    Conflict(String),
}

pub async fn create(db: &Db, key: Uuid, a: NewTransfer, owner: &str) -> Result<Creation, DbError> {
    let row = db
        .get()
        .await?
        .query(
            "EXEC dbo.CreateBankTransfer @P1,@P2,@P3,@P4,@P5,@P6",
            &[
                &key,
                &a.amount,
                &a.mode,
                &a.from_account,
                &a.to_account,
                &owner,
            ],
        )
        .await?
        .into_row()
        .await?
        .ok_or("Transfer creation returned no row")?;
    if let Some(error) = row.try_get::<&str, _>(2)? {
        return Ok(Creation::Conflict(error.to_owned()));
    }
    Ok(Creation::Accepted(
        row.try_get(0)?.ok_or("Missing transfer ID")?,
        row.try_get(1)?.ok_or("Missing replay status")?,
    ))
}

pub async fn apply(db: &Db, r: RailReport) -> Result<(), DbError> {
    let mut conn = db.get().await?;
    conn.query(
        "EXEC dbo.ApplyBankRailReport @P1,@P2,@P3,@P4,@P5",
        &[&r.id, &r.amount, &r.state, &r.from_bank, &r.to_bank],
    )
    .await?
    .into_row()
    .await?;
    Ok(())
}


pub async fn is_hosted_transfer(db: &Db, id: Uuid) -> Result<bool, DbError> {
    let mut conn=db.get().await?;
    let row=conn.query("EXEC dbo.IsHostedPaymentTransfer @P1", &[&id])
        .await?.into_row().await?.ok_or("Hosted transfer classification returned no row")?;
    row.try_get::<bool,_>(0)?.ok_or_else(||"Hosted transfer classification was null".into())
}
