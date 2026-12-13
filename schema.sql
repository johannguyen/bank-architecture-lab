IF DB_ID('BankLab') IS NULL CREATE DATABASE BankLab;
GO
IF DB_ID('RailLab') IS NULL CREATE DATABASE RailLab;
GO
USE BankLab;
GO
IF OBJECT_ID('dbo.Accounts','U') IS NULL BEGIN
 CREATE TABLE dbo.Accounts(
   Id varchar(16) NOT NULL PRIMARY KEY, Posted bigint NOT NULL, Reserved bigint NOT NULL DEFAULT 0,
   CHECK (Posted>=0 AND Reserved>=0 AND Reserved<=Posted)
 );
 INSERT dbo.Accounts(Id,Posted) VALUES ('alice',50000),('bob',20000);

 CREATE TABLE dbo.Transfers(
   Id uniqueidentifier NOT NULL PRIMARY KEY, RequestKey uniqueidentifier NOT NULL UNIQUE,
   Amount bigint NOT NULL CHECK(Amount BETWEEN 1 AND 100000000), Mode varchar(16) NOT NULL,
   State varchar(24) NOT NULL DEFAULT 'Pending',
   CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(), Deadline datetime2 NOT NULL,
   Restored bit NOT NULL DEFAULT 0,
   CHECK (State IN ('Pending','RestoredUnconfirmed','Settled','Rejected','Returned')),
   CHECK (Mode IN ('normal','late','reject'))
 );
 CREATE TABLE dbo.Outbox(
   TransferId uniqueidentifier NOT NULL PRIMARY KEY REFERENCES dbo.Transfers(Id),
   State varchar(16) NOT NULL DEFAULT 'Ready',
   LeaseUntil datetime2 NULL,
   CHECK (State IN ('Ready','Attempted','Final'))
 );
 CREATE TABLE dbo.Journal(
   Number bigint IDENTITY PRIMARY KEY,
   TransferId uniqueidentifier NOT NULL REFERENCES dbo.Transfers(Id),
   Kind varchar(24) NOT NULL, Debit varchar(48) NOT NULL,
   Credit varchar(48) NOT NULL, Amount bigint NOT NULL CHECK (Amount>0),
   RecordedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
   UNIQUE(TransferId, Kind), CHECK (Debit<>Credit)
 );
END;
GO
USE RailLab;
GO
IF OBJECT_ID('dbo.Liquidity','U') IS NULL BEGIN
 CREATE TABLE dbo.Liquidity(Id char(1) NOT NULL PRIMARY KEY, Balance bigint NOT NULL CHECK(Balance>=0));
 INSERT dbo.Liquidity VALUES ('A',1000000),('B',1000000);
 CREATE TABLE dbo.Instructions(
   Id uniqueidentifier NOT NULL PRIMARY KEY, Amount bigint NOT NULL CHECK(Amount>0),
   Mode varchar(16) NOT NULL, Result varchar(12) NOT NULL, VisibleAfter datetime2 NOT NULL,
   Returned bit NOT NULL DEFAULT 0
 );
END;
GO
