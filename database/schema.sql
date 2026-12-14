USE master;
GO
IF DB_ID('BankLab') IS NULL EXEC(N'CREATE DATABASE BankLab');
GO
IF DB_ID('RailLab') IS NULL EXEC(N'CREATE DATABASE RailLab');
GO
-- Init wrapper supplies only validated local credentials.
IF SUSER_ID('lab_bank') IS NULL CREATE LOGIN lab_bank WITH PASSWORD='$(BANK_APP_PASSWORD)', CHECK_POLICY=ON;
IF SUSER_ID('lab_rail') IS NULL CREATE LOGIN lab_rail WITH PASSWORD='$(RAIL_APP_PASSWORD)', CHECK_POLICY=ON;
GO
USE BankLab;
GO
IF USER_ID('lab_bank') IS NULL BEGIN
 CREATE USER lab_bank FOR LOGIN lab_bank;
 ALTER ROLE db_datareader ADD MEMBER lab_bank;
 ALTER ROLE db_datawriter ADD MEMBER lab_bank;
END;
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
IF USER_ID('lab_rail') IS NULL BEGIN
 CREATE USER lab_rail FOR LOGIN lab_rail;
 ALTER ROLE db_datareader ADD MEMBER lab_rail;
 ALTER ROLE db_datawriter ADD MEMBER lab_rail;
END;
GO
IF OBJECT_ID('dbo.Liquidity','U') IS NULL BEGIN
 CREATE TABLE dbo.Liquidity(Id char(1) NOT NULL PRIMARY KEY, Balance bigint NOT NULL CHECK(Balance>=0));
 INSERT dbo.Liquidity VALUES ('A',100000000),('B',100000000);
 CREATE TABLE dbo.Instructions(
   Id uniqueidentifier NOT NULL PRIMARY KEY, Amount bigint NOT NULL CHECK(Amount>0),
   Mode varchar(16) NOT NULL, Result varchar(12) NOT NULL, VisibleAfter datetime2 NOT NULL,
   Returned bit NOT NULL DEFAULT 0
 );
END;
GO
USE BankLab;
GO
IF COL_LENGTH('dbo.Accounts','AccountNumber') IS NULL BEGIN
 ALTER TABLE dbo.Accounts ADD AccountNumber bigint NULL, CustomerName nvarchar(80) NULL, BankSide char(1) NULL;
END;
GO
IF COLUMNPROPERTY(OBJECT_ID('dbo.Accounts'),'AccountNumber','AllowsNull')=1 BEGIN
 UPDATE dbo.Accounts SET AccountNumber=CASE WHEN Id='alice' THEN 100000000001 ELSE 200000000001 END,
  CustomerName=CASE WHEN Id='alice' THEN N'Alice' ELSE N'Bob' END,
  BankSide=CASE WHEN Id='alice' THEN 'A' ELSE 'B' END WHERE AccountNumber IS NULL;
 ALTER TABLE dbo.Accounts ALTER COLUMN AccountNumber bigint NOT NULL;
 ALTER TABLE dbo.Accounts ALTER COLUMN CustomerName nvarchar(80) NOT NULL;
 ALTER TABLE dbo.Accounts ALTER COLUMN BankSide char(1) NOT NULL;
 ALTER TABLE dbo.Accounts ADD CONSTRAINT UQ_Accounts_Number UNIQUE(AccountNumber);
 ALTER TABLE dbo.Accounts ADD CONSTRAINT CK_Accounts_Bank CHECK(BankSide IN ('A','B'));
END;
GO
IF COL_LENGTH('dbo.Transfers','FromId') IS NULL BEGIN
 ALTER TABLE dbo.Transfers ADD FromId varchar(16) NOT NULL CONSTRAINT DF_Transfers_From DEFAULT 'alice',
  ToId varchar(16) NOT NULL CONSTRAINT DF_Transfers_To DEFAULT 'bob';
END;
GO
IF OBJECT_ID('dbo.FK_Transfer_From','F') IS NULL BEGIN
 ALTER TABLE dbo.Transfers ADD CONSTRAINT FK_Transfer_From FOREIGN KEY(FromId) REFERENCES dbo.Accounts(Id);
 ALTER TABLE dbo.Transfers ADD CONSTRAINT FK_Transfer_To FOREIGN KEY(ToId) REFERENCES dbo.Accounts(Id);
 ALTER TABLE dbo.Transfers ADD CONSTRAINT CK_Transfers_DifferentAccounts CHECK(FromId<>ToId);
END;
GO
IF OBJECT_ID('dbo.AccountNumberSequence','SO') IS NULL
 EXEC(N'CREATE SEQUENCE dbo.AccountNumberSequence AS bigint START WITH 300000000001 INCREMENT BY 1 MAXVALUE 999999999999 NO CYCLE');
IF NOT EXISTS(SELECT 1 FROM sys.database_permissions WHERE major_id=OBJECT_ID('dbo.AccountNumberSequence') AND grantee_principal_id=USER_ID('lab_bank') AND permission_name='UPDATE')
 GRANT UPDATE ON OBJECT::dbo.AccountNumberSequence TO lab_bank;
GO
USE RailLab;
GO
IF COL_LENGTH('dbo.Instructions','FromBank') IS NULL
 ALTER TABLE dbo.Instructions ADD FromBank char(1) NOT NULL CONSTRAINT DF_Rail_From DEFAULT 'A',
 ToBank char(1) NOT NULL CONSTRAINT DF_Rail_To DEFAULT 'B';
GO
USE BankLab;
GO
IF COL_LENGTH('dbo.Outbox','CheckAfter') IS NULL
 ALTER TABLE dbo.Outbox ADD CheckAfter datetime2 NULL;
GO
IF COL_LENGTH('dbo.Outbox','CheckToken') IS NULL BEGIN
 BEGIN TRANSACTION;
 ALTER TABLE dbo.Outbox ADD CheckToken uniqueidentifier NULL;
 ALTER TABLE dbo.Outbox ADD CONSTRAINT DF_Outbox_CheckAfter DEFAULT SYSUTCDATETIME() FOR CheckAfter;
 UPDATE o SET CheckAfter=SYSUTCDATETIME()
 FROM dbo.Outbox o JOIN dbo.Transfers p ON p.Id=o.TransferId
 WHERE p.State='Pending' OR (p.State='RestoredUnconfirmed' AND o.State<>'Final')
   OR (p.State='Settled' AND p.CreatedAt>DATEADD(day,-1,SYSUTCDATETIME()));
 COMMIT;
END;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Outbox') AND name='IX_Outbox_Due')
 CREATE INDEX IX_Outbox_Due ON dbo.Outbox(CheckAfter,TransferId);
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Transfers') AND name='IX_Transfers_Deadline')
 CREATE INDEX IX_Transfers_Deadline ON dbo.Transfers(State,Deadline,Id);
GO

-- Account ownership is assigned upstream from a verified access token, never from a browser payload.
IF COL_LENGTH('dbo.Accounts','OwnerKey') IS NULL BEGIN
 ALTER TABLE dbo.Accounts ADD OwnerKey varchar(200) COLLATE Latin1_General_100_BIN2
  NOT NULL CONSTRAINT DF_Account_Owner DEFAULT 'system:unassigned';
END;
GO
UPDATE dbo.Accounts SET OwnerKey='user:33333333-3333-4333-8333-333333333333'
 WHERE Id IN ('alice','bob') AND OwnerKey='system:unassigned';
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Accounts') AND name='IX_Accounts_Owner')
 CREATE INDEX IX_Accounts_Owner ON dbo.Accounts(OwnerKey,AccountNumber);
GO
IF COL_LENGTH('dbo.Transfers','RequestOwnerKey') IS NULL
 ALTER TABLE dbo.Transfers ADD RequestOwnerKey varchar(200) COLLATE Latin1_General_100_BIN2 NULL;
GO
IF COLUMNPROPERTY(OBJECT_ID('dbo.Transfers'),'RequestOwnerKey','AllowsNull')=1 BEGIN
 BEGIN TRANSACTION;
 UPDATE t SET RequestOwnerKey=a.OwnerKey
 FROM dbo.Transfers t JOIN dbo.Accounts a ON a.Id=t.FromId WHERE RequestOwnerKey IS NULL;
 ALTER TABLE dbo.Transfers ALTER COLUMN RequestOwnerKey varchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL;
 DECLARE @old sysname;
 SELECT @old=k.name FROM sys.key_constraints k
 JOIN sys.index_columns i ON i.object_id=k.parent_object_id AND i.index_id=k.unique_index_id AND i.key_ordinal=1
 WHERE k.parent_object_id=OBJECT_ID('dbo.Transfers') AND k.type='UQ'
  AND COL_NAME(i.object_id,i.column_id)='RequestKey';
 IF @old IS NOT NULL
 BEGIN
   DECLARE @dropLegacy nvarchar(258)=N'ALTER TABLE dbo.Transfers DROP CONSTRAINT '+QUOTENAME(@old);
   EXEC sys.sp_executesql @dropLegacy;
 END;
 ALTER TABLE dbo.Transfers ADD CONSTRAINT UQ_Transfers_OwnerRequest UNIQUE(RequestOwnerKey,RequestKey);
 COMMIT TRANSACTION;
END;
GO

-- Shared write boundary for the .NET and Rust API replicas.
CREATE OR ALTER PROCEDURE dbo.LockLabResource @resource nvarchar(255) AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @result int;
 EXEC @result=sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=3000;
 IF @result<0 THROW 51000,'Could not acquire the resource lock.',1;
END;
GO
CREATE OR ALTER PROCEDURE dbo.CreateBankTransfer
 @key uniqueidentifier, @amount bigint, @mode varchar(16), @from bigint, @to bigint, @owner varchar(200),
 @transferId uniqueidentifier=NULL OUTPUT, @transferError nvarchar(160)=NULL OUTPUT, @returnRows bit=1, @merchantMovement bit=0
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @id uniqueidentifier, @replayed bit=0, @error nvarchar(160), @a varchar(16), @b varchar(16);
 DECLARE @first varchar(16), @second varchar(16), @lock nvarchar(255);
 BEGIN TRY
  BEGIN TRANSACTION;
  SET @lock='request:'+CONVERT(varchar(64),HASHBYTES('SHA2_256',CONCAT(@owner,':',CONVERT(varchar(36),@key))),2);
  EXEC dbo.LockLabResource @lock;
  SELECT @id=p.Id FROM dbo.Transfers p WHERE p.RequestKey=@key AND p.RequestOwnerKey=@owner;
  IF @id IS NOT NULL BEGIN
   IF EXISTS(SELECT 1 FROM dbo.Transfers p JOIN dbo.Accounts a ON p.FromId=a.Id
      JOIN dbo.Accounts b ON p.ToId=b.Id WHERE p.Id=@id AND p.Amount=@amount AND p.Mode=@mode
      AND a.AccountNumber=@from AND b.AccountNumber=@to)
     SET @replayed=1;
   ELSE SET @error='Key already used with a different payload.';
  END ELSE BEGIN
   SELECT @a=Id FROM dbo.Accounts WHERE AccountNumber=@from AND OwnerKey=@owner;
   SELECT @b=Id FROM dbo.Accounts WHERE AccountNumber=@to;
   IF @merchantMovement=0 AND EXISTS(SELECT 1 FROM dbo.PaymentMerchants WHERE PayeeId=@a)
    SET @error='Merchant funds are managed by the hosted settlement workflow.';
   ELSE IF @a IS NULL OR @b IS NULL OR @a=@b SET @error='Choose a source account you own and an existing recipient.';
   ELSE BEGIN
    SELECT @first=CASE WHEN @a COLLATE Latin1_General_100_BIN2 < @b THEN @a ELSE @b END,
           @second=CASE WHEN @a COLLATE Latin1_General_100_BIN2 < @b THEN @b ELSE @a END;
    SET @lock='account:'+@first;
    EXEC dbo.LockLabResource @lock;
    SET @lock='account:'+@second;
    EXEC dbo.LockLabResource @lock;
    UPDATE dbo.Accounts SET Reserved=Reserved+@amount WHERE Id=@a AND Posted-Reserved>=@amount;
    IF @@ROWCOUNT<>1 SET @error='Insufficient available funds.';
    ELSE BEGIN
     SET @id=NEWID();
     INSERT dbo.Transfers(Id,RequestKey,Amount,Mode,Deadline,FromId,ToId,RequestOwnerKey)
      VALUES(@id,@key,@amount,@mode,DATEADD(second,10,SYSUTCDATETIME()),@a,@b,@owner);
     INSERT dbo.Outbox(TransferId) VALUES(@id);
    END;
   END;
  END;
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
 SELECT @transferId=@id,@transferError=@error;
 IF @returnRows=1 SELECT @id AS Id,@replayed AS Replayed,@error AS Error;
END;
GO
GRANT EXECUTE ON OBJECT::dbo.CreateBankTransfer TO lab_bank;
GO

CREATE OR ALTER PROCEDURE dbo.ApplyBankRailReport
 @id uniqueidentifier,@amount bigint,@result varchar(24),@fromBank char(1),@toBank char(1)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @a varchar(16),@b varchar(16),@n bigint,@state varchar(24),@restored bit,@applied int=0;
 DECLARE @first varchar(16),@second varchar(16),@lock nvarchar(255);
 DECLARE @source varchar(48),@recipient varchar(48),@oldBank char(1),@newBank char(1),@fromCash varchar(48),@toCash varchar(48);
 BEGIN TRY
  BEGIN TRANSACTION;
  SET @lock='transfer:'+LOWER(REPLACE(CONVERT(varchar(36),@id),'-',''));
  EXEC dbo.LockLabResource @lock;
  SELECT @a=p.FromId,@b=p.ToId,@n=p.Amount,@state=p.State,@restored=p.Restored,
         @source=CONCAT('Deposit:',a.AccountNumber),@recipient=CONCAT('Deposit:',b.AccountNumber),
         @oldBank=a.BankSide,@newBank=b.BankSide
  FROM dbo.Transfers p JOIN dbo.Accounts a ON p.FromId=a.Id JOIN dbo.Accounts b ON p.ToId=b.Id WHERE p.Id=@id;
  IF @n IS NULL OR @n<>@amount OR @oldBank<>@fromBank OR @newBank<>@toBank THROW 51001,'Unmatched rail report.',1;
  IF @result NOT IN ('Settled','Returned','Rejected') THROW 51002,'Unsupported rail report.',1;
  SET @fromCash=CONCAT('SettlementCash:',@oldBank);
  SET @toCash=CONCAT('SettlementCash:',@newBank);
  IF @state NOT IN ('Returned','Rejected') BEGIN
   SELECT @first=CASE WHEN @a COLLATE Latin1_General_100_BIN2 < @b THEN @a ELSE @b END,
          @second=CASE WHEN @a COLLATE Latin1_General_100_BIN2 < @b THEN @b ELSE @a END;
   SET @lock='account:'+@first;
   EXEC dbo.LockLabResource @lock;
   SET @lock='account:'+@second;
   EXEC dbo.LockLabResource @lock;
   IF @result IN ('Settled','Returned') AND @state IN ('Pending','RestoredUnconfirmed') BEGIN
    IF @restored=0 UPDATE dbo.Accounts SET Posted=Posted-@n,Reserved=Reserved-@n WHERE Id=@a;
    UPDATE dbo.Accounts SET Posted=Posted+@n WHERE Id=@b;
    INSERT dbo.Journal(TransferId,Kind,Debit,Credit,Amount) VALUES
     (@id,'Settlement',CASE WHEN @restored=1 THEN 'LateSettlementReview' ELSE @source END,@fromCash,@n),
     (@id,'Incoming',@toCash,@recipient,@n);
    SET @state='Settled';
    SET @applied=1;
   END;
   IF @result='Returned' BEGIN
    IF @restored=0 UPDATE dbo.Accounts SET Posted=Posted+@n WHERE Id=@a;
    UPDATE dbo.Accounts SET Posted=Posted-@n WHERE Id=@b AND Posted-Reserved>=@n;
    DECLARE @reclaimed int=@@ROWCOUNT;
    INSERT dbo.Journal(TransferId,Kind,Debit,Credit,Amount) VALUES
     (@id,'ReturnCredit',@fromCash,CASE WHEN @restored=1 THEN 'LateSettlementReview' ELSE @source END,@n),
     (@id,'ReturnDebit',CASE WHEN @reclaimed=1 THEN @recipient ELSE 'ReturnRecoveryReview' END,@toCash,@n);
    SET @state='Returned';
    SET @applied=1;
   END;
   IF @result='Rejected' AND @state IN ('Pending','RestoredUnconfirmed') BEGIN
    IF @restored=0 UPDATE dbo.Accounts SET Reserved=Reserved-@n WHERE Id=@a;
    SET @state='Rejected';
    SET @applied=1;
   END;
   IF @applied=1 BEGIN
    UPDATE dbo.Transfers SET State=@state WHERE Id=@id;
    UPDATE dbo.Outbox SET State='Final' WHERE TransferId=@id;
   END;
  END;
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
 SELECT @applied;
END;
GO
GRANT EXECUTE ON OBJECT::dbo.ApplyBankRailReport TO lab_bank;
GO

-- Opening credits are synthetic and assigned only on first insert.
IF NOT EXISTS(SELECT 1 FROM dbo.Accounts WHERE Id='booking-shop') BEGIN
 INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,OwnerKey)
 VALUES('booking-shop',100000000,299999999988,N'BookingApp','B','user:33000000-0000-4000-8000-000000000001');
END;
UPDATE dbo.Accounts SET OwnerKey='user:33000000-0000-4000-8000-000000000001', CustomerName=N'BookingApp'
 WHERE Id='booking-shop' AND OwnerKey='system:booking-shop';
GO
INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,OwnerKey)
 SELECT d.Id,1000000,d.Number,d.DisplayName,d.Bank,d.OwnerKey FROM (VALUES
 ('demo-user1',299999999771,N'user1','A','user:31000000-0000-4000-8000-000000000001'),
 ('demo-user2',299999999772,N'user2','A','user:31000000-0000-4000-8000-000000000002'),
 ('demo-user3',299999999773,N'user3','A','user:31000000-0000-4000-8000-000000000003'),
 ('demo-host1',299999999781,N'host1','B','user:32000000-0000-4000-8000-000000000001'),
 ('demo-host2',299999999782,N'host2','B','user:32000000-0000-4000-8000-000000000002'),
 ('demo-host3',299999999783,N'host3','B','user:32000000-0000-4000-8000-000000000003')
 ) d(Id,Number,DisplayName,Bank,OwnerKey)
 WHERE NOT EXISTS(SELECT 1 FROM dbo.Accounts a WHERE a.Id=d.Id);
GO
IF OBJECT_ID('dbo.DemoApprovalPins','U') IS NULL
 CREATE TABLE dbo.DemoApprovalPins(
    OwnerKey varchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL PRIMARY KEY,
    Salt uniqueidentifier NOT NULL,
    PinDigest binary(32) NOT NULL
 );
GO
-- The known fixture PINs are not a production security factor or an identity credential.
DECLARE @seeds TABLE(OwnerKey varchar(200),Pin varchar(4),Salt uniqueidentifier DEFAULT NEWID());
INSERT @seeds(OwnerKey,Pin)
 SELECT a.OwnerKey,a.Pin
 FROM (VALUES
 ('user:31000000-0000-4000-8000-000000000001','1111'),('user:31000000-0000-4000-8000-000000000002','2222'),
 ('user:31000000-0000-4000-8000-000000000003','3333'),('user:32000000-0000-4000-8000-000000000001','7777'),
 ('user:32000000-0000-4000-8000-000000000002','8888'),('user:32000000-0000-4000-8000-000000000003','9999'),
 ('user:33000000-0000-4000-8000-000000000001','0000')) a(OwnerKey,Pin)

 WHERE NOT EXISTS(SELECT 1 FROM dbo.DemoApprovalPins p WHERE p.OwnerKey=a.OwnerKey);
INSERT dbo.DemoApprovalPins(OwnerKey,Salt,PinDigest)
 SELECT OwnerKey,Salt,HASHBYTES('SHA2_256',CONCAT(CONVERT(varchar(36),Salt),':',Pin)) FROM @seeds;
GO

-- Only verified service client IDs registered here may use hosted payment APIs.
IF NOT EXISTS(SELECT 1 FROM dbo.Accounts WHERE Id='webshop-store')
 INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,OwnerKey)
 VALUES('webshop-store',0,299999999989,N'WebshopDemo','B','user:34000000-0000-4000-8000-000000000001');
GO
IF OBJECT_ID('dbo.PaymentMerchants','U') IS NULL BEGIN
 CREATE TABLE dbo.PaymentMerchants(
  ClientId varchar(128) COLLATE Latin1_General_100_BIN2 NOT NULL PRIMARY KEY,
  PayeeId varchar(16) NOT NULL UNIQUE REFERENCES dbo.Accounts(Id),
  Label nvarchar(80) NOT NULL,
  AllowPayout bit NOT NULL DEFAULT 0
 );
 CREATE TABLE dbo.PaymentMerchantReturns(
  ClientId varchar(128) COLLATE Latin1_General_100_BIN2 NOT NULL REFERENCES dbo.PaymentMerchants(ClientId),
  ReturnUrl nvarchar(400) COLLATE Latin1_General_100_BIN2 NOT NULL,
  IsDefault bit NOT NULL,
  PRIMARY KEY NONCLUSTERED(ClientId,ReturnUrl),
  CHECK(ReturnUrl LIKE N'https://%' OR ReturnUrl LIKE N'http://localhost:%' OR ReturnUrl LIKE N'http://127.0.0.1:%')
 );
 CREATE UNIQUE INDEX IX_Merchant_DefaultReturn ON dbo.PaymentMerchantReturns(ClientId) WHERE IsDefault=1;
 CREATE TABLE dbo.PaymentMerchantPayoutAccounts(
  ClientId varchar(128) COLLATE Latin1_General_100_BIN2 NOT NULL REFERENCES dbo.PaymentMerchants(ClientId),
  AccountId varchar(16) NOT NULL REFERENCES dbo.Accounts(Id),
  PRIMARY KEY(ClientId,AccountId)
 );
END;
GO
IF COL_LENGTH('dbo.PaymentMerchants','CheckoutEnabled') IS NULL
 ALTER TABLE dbo.PaymentMerchants ADD CheckoutEnabled bit NOT NULL
 CONSTRAINT DF_PaymentMerchants_CheckoutEnabled DEFAULT 1;
GO
INSERT dbo.PaymentMerchants(ClientId,PayeeId,Label,AllowPayout)
 SELECT d.ClientId,d.PayeeId,d.Label,d.AllowPayout FROM (VALUES
 ('booking-checkout','booking-shop',N'BookingApp',1),
 ('webshop-checkout','webshop-store',N'WebshopDemo',0)
 ) d(ClientId,PayeeId,Label,AllowPayout)
 WHERE NOT EXISTS(SELECT 1 FROM dbo.PaymentMerchants m WHERE m.ClientId=d.ClientId);
INSERT dbo.PaymentMerchantReturns(ClientId,ReturnUrl,IsDefault)
 SELECT d.ClientId,d.ReturnUrl,1 FROM (VALUES
 ('booking-checkout',N'http://localhost:8090/payment-return'),
 ('webshop-checkout',N'http://localhost:8095/payment-return')
 ) d(ClientId,ReturnUrl)
 WHERE NOT EXISTS(SELECT 1 FROM dbo.PaymentMerchantReturns r WHERE r.ClientId=d.ClientId AND r.IsDefault=1);
INSERT dbo.PaymentMerchantPayoutAccounts(ClientId,AccountId)
 SELECT 'booking-checkout',a.Id FROM dbo.Accounts a
 WHERE ((a.Id='demo-host1' AND a.OwnerKey='user:32000000-0000-4000-8000-000000000001') OR
        (a.Id='demo-host2' AND a.OwnerKey='user:32000000-0000-4000-8000-000000000002') OR
        (a.Id='demo-host3' AND a.OwnerKey='user:32000000-0000-4000-8000-000000000003'))
   AND NOT EXISTS(SELECT 1 FROM dbo.PaymentMerchantPayoutAccounts p
                  WHERE p.ClientId='booking-checkout' AND p.AccountId=a.Id);
GO
-- Operator onboarding only. Do not grant the bank application login EXECUTE on this procedure.
CREATE OR ALTER PROCEDURE dbo.RegisterPaymentMerchant
 @clientId varchar(max),@payeeAccount bigint,@returnUrl nvarchar(max),
 @allowPayout bit=0,@expectedLabel nvarchar(max)=NULL,@allowLoopbackHttp bit=0,@suppressResult bit=0
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF USER_NAME()<>N'dbo' AND COALESCE(IS_MEMBER('db_owner'),0)<>1 AND COALESCE(IS_SRVROLEMEMBER('sysadmin'),0)<>1
  THROW 51020,'Merchant registration requires a database administrator.',1;
 IF @allowPayout IS NULL OR @clientId IS NULL OR DATALENGTH(@clientId) NOT BETWEEN 1 AND 128
  OR @clientId COLLATE Latin1_General_100_BIN2 LIKE '%[^a-zA-Z0-9_-]%'
  OR DATALENGTH(@clientId)<>DATALENGTH(RTRIM(@clientId))
  THROW 51021,'Invalid number of characters or client identifier characters.',1;
 IF @returnUrl IS NULL OR DATALENGTH(@returnUrl) NOT BETWEEN 2 AND 800
    OR DATALENGTH(@returnUrl)<>DATALENGTH(RTRIM(@returnUrl))
  THROW 51022,'Invalid return URI length.',1;
 -- Validate characters numerically so ranges cannot depend on SQL LIKE or collation.
 DECLARE @offset int=1,@point int;
 WHILE @offset<=LEN(@returnUrl)
 BEGIN
  SET @point=UNICODE(SUBSTRING(@returnUrl,@offset,1));
  IF NOT (@point BETWEEN 48 AND 57 OR @point BETWEEN 65 AND 90 OR @point BETWEEN 97 AND 122
      OR @point IN(33,36,37,38,40,41,42,43,44,45,46,47,58,59,61,63,95,126))
   THROW 51022,'Invalid character in merchant return URI.',1;
  SET @offset+=1;
 END;
 DECLARE @https bit=CASE WHEN LEFT(@returnUrl,8) COLLATE Latin1_General_100_BIN2=N'https://' THEN 1 ELSE 0 END;
 IF @https=0 AND (ISNULL(@allowLoopbackHttp,0)<>1 OR LEFT(@returnUrl,7) COLLATE Latin1_General_100_BIN2<>N'http://')
  THROW 51023,'Merchant return URIs must use HTTPS. Demo HTTP requires explicit loopback opt-in.',1;

 DECLARE @rest nvarchar(400)=SUBSTRING(@returnUrl,IIF(@https=1,9,8),400),
         @pathAt int,@authority nvarchar(400),@colon int,@host nvarchar(400),@portText nvarchar(400),@port int;
 SET @pathAt=CHARINDEX(N'/',@rest COLLATE Latin1_General_100_BIN2);
 IF @pathAt<2 THROW 51022,'Return URI requires a valid host and absolute path.',1;
 SET @authority=LEFT(@rest,@pathAt-1);
 SET @colon=CHARINDEX(N':',@authority COLLATE Latin1_General_100_BIN2);
 SET @host=CASE WHEN @colon>0 THEN LEFT(@authority,@colon-1) ELSE @authority END;
 IF LEN(@host) NOT BETWEEN 1 AND 253 OR LEFT(@host,1) COLLATE Latin1_General_100_BIN2=N'.'
    OR RIGHT(@host,1) COLLATE Latin1_General_100_BIN2=N'.'
    OR CHARINDEX(N'..',@host COLLATE Latin1_General_100_BIN2)>0
  THROW 51022,'Invalid merchant return host.',1;
 SET @offset=1;
 WHILE @offset<=LEN(@host)
 BEGIN
  SET @point=UNICODE(SUBSTRING(@host,@offset,1));
  IF NOT (@point BETWEEN 48 AND 57 OR @point BETWEEN 65 AND 90 OR @point BETWEEN 97 AND 122 OR @point IN(45,46))
   THROW 51022,'Invalid character in merchant return host.',1;
  SET @offset+=1;
 END;
 IF @colon>0 BEGIN
  SET @portText=SUBSTRING(@authority,@colon+1,400);
  SET @port=TRY_CONVERT(int,@portText);
  IF @port IS NULL OR @port NOT BETWEEN 1 AND 65535
    OR @portText COLLATE Latin1_General_100_BIN2<>CONVERT(nvarchar(5),@port)
    THROW 51022,'Return URI port is invalid.',1;
 END;
 IF @https=0 AND (@host COLLATE Latin1_General_100_BIN2 NOT IN (N'localhost',N'127.0.0.1') OR @colon=0)
  THROW 51023,'Demo HTTP return URI must be on loopback with an explicit port.',1;

 DECLARE @payee varchar(16),@label nvarchar(80),@existingPayee varchar(16),
         @existingLabel nvarchar(80),@existingPayout bit,@default nvarchar(400);
 BEGIN TRY
  BEGIN TRANSACTION;
  EXEC dbo.LockLabResource 'merchant-registration';
  SELECT @payee=Id,@label=CustomerName FROM dbo.Accounts WHERE AccountNumber=@payeeAccount;
  IF @payee IS NULL THROW 51024,'Create a dedicated Bank merchant account before registration.',1;
  IF @expectedLabel IS NOT NULL AND (@expectedLabel COLLATE Latin1_General_100_BIN2<>@label
    OR DATALENGTH(@expectedLabel)<>DATALENGTH(@label))
   THROW 51025,'Configured label does not match the Bank account name.',1;
  SELECT @existingPayee=PayeeId,@existingLabel=Label,@existingPayout=AllowPayout
   FROM dbo.PaymentMerchants WHERE ClientId=@clientId;
  IF @existingPayee IS NOT NULL AND (@existingPayee<>@payee OR @existingPayout<>@allowPayout OR
    @existingLabel COLLATE Latin1_General_100_BIN2<>@label OR DATALENGTH(@existingLabel)<>DATALENGTH(@label))
   THROW 51026,'Existing merchant registration does not match the requested account, label or payout entitlement.',1;
  IF @existingPayee IS NULL BEGIN
   IF EXISTS(SELECT 1 FROM dbo.PaymentMerchants WHERE PayeeId=@payee)
    THROW 51027,'The payee account is already registered to another merchant.',1;
   INSERT dbo.PaymentMerchants(ClientId,PayeeId,Label,AllowPayout)
    VALUES(@clientId,@payee,@label,@allowPayout);
  END;
  SELECT @default=ReturnUrl FROM dbo.PaymentMerchantReturns WHERE ClientId=@clientId AND IsDefault=1;
  IF NOT EXISTS(SELECT 1 FROM dbo.PaymentMerchantReturns WHERE ClientId=@clientId
        AND ReturnUrl=@returnUrl COLLATE Latin1_General_100_BIN2 AND DATALENGTH(ReturnUrl)=DATALENGTH(@returnUrl))
   INSERT dbo.PaymentMerchantReturns(ClientId,ReturnUrl,IsDefault)
    VALUES(@clientId,@returnUrl,CASE WHEN @default IS NULL THEN 1 ELSE 0 END);
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
 IF @suppressResult=0 SELECT @clientId AS clientId,@payeeAccount AS payeeAccount,@label AS label,
  @returnUrl AS returnUrl,COALESCE(@default,@returnUrl) AS defaultReturnUrl,@allowPayout AS allowPayout;
END;
GO
DENY EXECUTE ON OBJECT::dbo.RegisterPaymentMerchant TO lab_bank;
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.PaymentMerchants TO lab_bank;
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.PaymentMerchantReturns TO lab_bank;
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.PaymentMerchantPayoutAccounts TO lab_bank;
GO

CREATE OR ALTER PROCEDURE dbo.IsPaymentMerchant @owner varchar(200) AS
BEGIN
 SET NOCOUNT ON;
 SELECT CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.PaymentMerchants
  WHERE CONCAT('service:',ClientId)=@owner COLLATE Latin1_General_100_BIN2
    AND DATALENGTH(CONCAT('service:',ClientId))=DATALENGTH(@owner))
  THEN 1 ELSE 0 END AS bit);
END;
GO
GRANT EXECUTE ON OBJECT::dbo.IsPaymentMerchant TO lab_bank;
GO

IF OBJECT_ID('dbo.PaymentIntents','U') IS NULL BEGIN
 CREATE TABLE dbo.PaymentIntents(
  Id uniqueidentifier NOT NULL CONSTRAINT PK_PaymentIntents PRIMARY KEY,
  RequestOwner varchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL,
  RequestKey uniqueidentifier NOT NULL,
  BookingReference uniqueidentifier NOT NULL,
  Amount bigint NOT NULL CHECK(Amount BETWEEN 1 AND 100000000),
  Currency char(3) NOT NULL CHECK(Currency='EUR'),
  PayeeId varchar(16) NOT NULL REFERENCES dbo.Accounts(Id),
  ExpiresAt datetime2 NOT NULL CONSTRAINT DF_PaymentIntent_Expires DEFAULT DATEADD(minute,10,SYSUTCDATETIME()),
  TransferKey uniqueidentifier NOT NULL CONSTRAINT DF_PaymentIntent_TransferKey DEFAULT NEWID(),
  PayerOwner varchar(200) COLLATE Latin1_General_100_BIN2 NULL,
  TransferId uniqueidentifier NULL REFERENCES dbo.Transfers(Id),
  Declined bit NOT NULL CONSTRAINT DF_PaymentIntent_Declined DEFAULT 0,
  CONSTRAINT UQ_PaymentIntent_Request UNIQUE(RequestOwner,RequestKey),
  CONSTRAINT CK_PaymentIntent_Payer CHECK((PayerOwner IS NULL AND TransferId IS NULL AND Declined=0)
       OR (PayerOwner IS NOT NULL AND ((TransferId IS NOT NULL AND Declined=0) OR (TransferId IS NULL AND Declined=1))))
 );
 CREATE UNIQUE INDEX IX_PaymentIntent_Transfer ON dbo.PaymentIntents(TransferId) WHERE TransferId IS NOT NULL;
END;
GO
-- Backfill only the legacy trusted Booking merchant; retain existing transfer/request references.
IF COL_LENGTH('dbo.PaymentIntents','MerchantClientId') IS NULL
 ALTER TABLE dbo.PaymentIntents ADD MerchantClientId varchar(128) COLLATE Latin1_General_100_BIN2 NULL,
  PayeeLabel nvarchar(80) NULL, ReturnUrl nvarchar(400) COLLATE Latin1_General_100_BIN2 NULL;
GO
IF COLUMNPROPERTY(OBJECT_ID('dbo.PaymentIntents'),'MerchantClientId','AllowsNull')=1
BEGIN
 SET XACT_ABORT ON;
 BEGIN TRANSACTION;
 UPDATE i SET MerchantClientId=m.ClientId,PayeeLabel=m.Label,ReturnUrl=r.ReturnUrl
 FROM dbo.PaymentIntents i JOIN dbo.PaymentMerchants m ON i.PayeeId=m.PayeeId AND i.RequestOwner=CONCAT('service:',m.ClientId)
 JOIN dbo.PaymentMerchantReturns r ON r.ClientId=m.ClientId AND r.IsDefault=1
 WHERE i.MerchantClientId IS NULL;
 IF EXISTS(SELECT 1 FROM dbo.PaymentIntents WHERE MerchantClientId IS NULL OR PayeeLabel IS NULL OR ReturnUrl IS NULL)
  THROW 51014,'A legacy payment intent has no trusted merchant profile.',1;
 ALTER TABLE dbo.PaymentIntents ALTER COLUMN MerchantClientId varchar(128) COLLATE Latin1_General_100_BIN2 NOT NULL;
 ALTER TABLE dbo.PaymentIntents ALTER COLUMN PayeeLabel nvarchar(80) NOT NULL;
 ALTER TABLE dbo.PaymentIntents ALTER COLUMN ReturnUrl nvarchar(400) COLLATE Latin1_General_100_BIN2 NOT NULL;
 ALTER TABLE dbo.PaymentIntents ADD CONSTRAINT FK_PaymentIntent_Merchant
  FOREIGN KEY(MerchantClientId) REFERENCES dbo.PaymentMerchants(ClientId);
 COMMIT TRANSACTION;
END;
GO
CREATE OR ALTER VIEW dbo.PaymentIntentStatus AS
 SELECT i.Id,i.RequestOwner,i.PayerOwner,i.Declined,i.TransferId,i.BookingReference,
        i.Amount,i.Currency,i.ExpiresAt,i.PayeeLabel AS Payee,i.ReturnUrl,
        CASE WHEN i.Declined=1 THEN 'Rejected'
             WHEN t.State IN ('Settled','Rejected','Returned') THEN t.State
             WHEN i.TransferId IS NOT NULL THEN 'Pending'
             WHEN i.ExpiresAt<=SYSUTCDATETIME() THEN 'Expired'
             ELSE 'AwaitingApproval' END AS Status
 FROM dbo.PaymentIntents i
 LEFT JOIN dbo.Transfers t ON t.Id=i.TransferId;
GO
CREATE OR ALTER PROCEDURE dbo.ReadPaymentIntent @id uniqueidentifier,@owner varchar(200),@human bit AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @json nvarchar(max);
 SET @json=(SELECT Id AS id,Amount AS amount,Currency AS currency,Status AS status,Payee AS payee,ReturnUrl AS returnUrl,
   BookingReference AS bookingReference,TransferId AS transferId,CONCAT(CONVERT(varchar(33),ExpiresAt,126),'Z') AS expiresAt,
   CAST(CASE WHEN @human=1 AND EXISTS(SELECT 1 FROM dbo.DemoApprovalPins p WHERE p.OwnerKey=@owner) THEN 1 ELSE 0 END AS bit) AS requiresPin
   FROM dbo.PaymentIntentStatus WHERE Id=@id
   AND ((@human=0 AND RequestOwner=@owner) OR (@human=1 AND (PayerOwner IS NULL OR PayerOwner=@owner)))
   FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
 SELECT NULLIF(@json,'');
END;
GO
CREATE OR ALTER PROCEDURE dbo.CreatePaymentIntent @key uniqueidentifier,@amount bigint,@currency char(3),
 @booking uniqueidentifier,@owner varchar(200),@returnUrl nvarchar(max)=NULL AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @id uniqueidentifier,@state int=201,@lock nvarchar(255),@client varchar(128),
         @payee varchar(16),@label nvarchar(80),@vetted nvarchar(400),@error nvarchar(160);
 SELECT @client=ClientId,@payee=PayeeId,@label=Label FROM dbo.PaymentMerchants
  WHERE CONCAT('service:',ClientId)=@owner COLLATE Latin1_General_100_BIN2
   AND DATALENGTH(CONCAT('service:',ClientId))=DATALENGTH(@owner);
 IF @client IS NULL BEGIN
  SELECT 403 AS StatusCode,@id AS Id,N'Checkout client not registered.' AS Error;
  RETURN;
 END;
 SELECT @vetted=ReturnUrl FROM dbo.PaymentMerchantReturns
 WHERE ClientId=@client AND ((@returnUrl IS NULL AND IsDefault=1)
    OR (ReturnUrl=@returnUrl COLLATE Latin1_General_100_BIN2 AND DATALENGTH(ReturnUrl)=DATALENGTH(@returnUrl)));
 IF @vetted IS NULL BEGIN
  SELECT 400 AS StatusCode,@id AS Id,N'Return URL is not registered for this merchant.' AS Error;
  RETURN;
 END;
 BEGIN TRY
  BEGIN TRANSACTION;
  -- Coordinate with merchant credential revocation; an existing JWT cannot open
  -- a new intent after disable commits. Existing intents and refunds are unaffected.
  IF NOT EXISTS(SELECT 1 FROM dbo.PaymentMerchants WITH(HOLDLOCK) WHERE ClientId=@client AND CheckoutEnabled=1)
  BEGIN
   COMMIT TRANSACTION;
   SELECT 403 AS StatusCode,@id AS Id,N'Checkout is disabled for this merchant.' AS Error;
   RETURN;
  END;
  SET @lock='intent-request:'+CONVERT(varchar(64),HASHBYTES('SHA2_256',CONCAT(@owner,':',CONVERT(varchar(36),@key))),2);
  EXEC dbo.LockLabResource @lock;
  SELECT @id=Id FROM dbo.PaymentIntents WITH (UPDLOCK) WHERE RequestOwner=@owner AND RequestKey=@key;
  IF @id IS NULL BEGIN
   SET @id=NEWID();
   INSERT dbo.PaymentIntents(Id,RequestOwner,RequestKey,BookingReference,Amount,Currency,
     PayeeId,MerchantClientId,PayeeLabel,ReturnUrl)
   VALUES(@id,@owner,@key,@booking,@amount,@currency,@payee,@client,@label,@vetted);
  END ELSE IF EXISTS(SELECT 1 FROM dbo.PaymentIntents WHERE Id=@id
                     AND Amount=@amount AND Currency=@currency AND BookingReference=@booking
                     AND (@returnUrl IS NULL OR (ReturnUrl=@vetted AND DATALENGTH(ReturnUrl)=DATALENGTH(@vetted))))
   SET @state=200;
  ELSE BEGIN
   SET @state=409;
   SET @error=N'This key is bound to another payment request.';
  END;
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
 SELECT @state AS StatusCode,@id AS Id,@error AS Error;
END;
GO
CREATE OR ALTER PROCEDURE dbo.DecidePaymentIntent @id uniqueidentifier,@owner varchar(200),
 @from bigint,@decline bit,@pin varchar(32)=NULL,@allowDemoPin bit=0 AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @payer varchar(200),@amount bigint,@to bigint,@key uniqueidentifier,@prior uniqueidentifier,
         @until datetime2,@declined bit,@transfer uniqueidentifier,@error nvarchar(160),@status int=200,@lock nvarchar(255);
 IF @owner NOT LIKE 'user:%' THROW 51011,'Bank customer required.',1;
 BEGIN TRY
  BEGIN TRANSACTION;
  SET @lock='intent:'+LOWER(REPLACE(CONVERT(varchar(36),@id),'-',''));
  EXEC dbo.LockLabResource @lock;
  SELECT @payer=i.PayerOwner,@amount=i.Amount,@to=a.AccountNumber,@key=i.TransferKey,
         @prior=i.TransferId,@until=i.ExpiresAt,@declined=i.Declined
   FROM dbo.PaymentIntents i JOIN dbo.Accounts a ON i.PayeeId=a.Id WHERE i.Id=@id;
  IF @amount IS NULL OR (@payer IS NOT NULL AND @payer<>@owner) SET @status=404;
  ELSE IF @payer IS NOT NULL BEGIN
   IF @decline<>@declined OR (@decline=0 AND NOT EXISTS(SELECT 1 FROM dbo.Transfers t
       JOIN dbo.Accounts a ON a.Id=t.FromId WHERE t.Id=@prior AND a.AccountNumber=@from))
   BEGIN
    SET @status=409;
    SET @error='Payment already has a different decision.';
   END;
  END ELSE IF @until<=SYSUTCDATETIME() BEGIN
   SET @status=409;
   SET @error='The payment request has expired.';
  END ELSE IF @decline=1
   UPDATE dbo.PaymentIntents SET PayerOwner=@owner,Declined=1 WHERE Id=@id;
  ELSE IF EXISTS(SELECT 1 FROM dbo.DemoApprovalPins p WHERE p.OwnerKey=@owner)
     AND (@allowDemoPin=0 OR @pin IS NULL OR DATALENGTH(@pin)<>4
       OR @pin COLLATE Latin1_General_100_BIN2 NOT LIKE '[0-9][0-9][0-9][0-9]'
       OR NOT EXISTS(SELECT 1 FROM dbo.DemoApprovalPins p WHERE p.OwnerKey=@owner
         AND p.PinDigest=HASHBYTES('SHA2_256',CONCAT(CONVERT(varchar(36),p.Salt),':',@pin))))
  BEGIN
   SET @status=403;
   SET @error=CASE WHEN @allowDemoPin=1 THEN 'Enter the correct demo approval PIN.' ELSE 'Demo PIN authorization is disabled in this environment.' END;
  END ELSE BEGIN
   -- Uses the same account locks, available balance check, ledger and outbox as normal bank transfers.
   EXEC dbo.CreateBankTransfer @key,@amount,'normal',@from,@to,@owner,
        @transferId=@transfer OUTPUT,@transferError=@error OUTPUT,@returnRows=0;
   IF @error IS NOT NULL OR @transfer IS NULL SET @status=409;
   ELSE UPDATE dbo.PaymentIntents SET PayerOwner=@owner,TransferId=@transfer WHERE Id=@id;
  END;
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
 SELECT @status,@error;
END;
GO
GRANT EXECUTE ON OBJECT::dbo.ReadPaymentIntent TO lab_bank;
GRANT EXECUTE ON OBJECT::dbo.CreatePaymentIntent TO lab_bank;
GRANT EXECUTE ON OBJECT::dbo.DecidePaymentIntent TO lab_bank;
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.PaymentIntents TO lab_bank;
GO

-- An intent can have exactly one economic disposition: original-payer refund OR host payout.
IF OBJECT_ID('dbo.PaymentIntentDispositions','U') IS NULL BEGIN
 CREATE TABLE dbo.PaymentIntentDispositions(
  Id uniqueidentifier NOT NULL PRIMARY KEY,
  IntentId uniqueidentifier NOT NULL UNIQUE REFERENCES dbo.PaymentIntents(Id),
  Kind varchar(8) NOT NULL CHECK(Kind IN ('Refund','Payout')),
  DestinationId varchar(16) NOT NULL REFERENCES dbo.Accounts(Id),
  TransferId uniqueidentifier NOT NULL UNIQUE REFERENCES dbo.Transfers(Id)
 );
 CREATE TABLE dbo.PaymentIntentDispositionRequests(
  RequestOwner varchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL,
  RequestKey uniqueidentifier NOT NULL,
  DispositionId uniqueidentifier NOT NULL REFERENCES dbo.PaymentIntentDispositions(Id),
  PRIMARY KEY(RequestOwner,RequestKey)
 );
END;
GO
CREATE OR ALTER PROCEDURE dbo.ReadPaymentIntentDisposition @intent uniqueidentifier,@owner varchar(200) AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @json nvarchar(max);
 SET @json=(SELECT d.Id AS id,d.Kind AS kind,i.Amount AS amount,i.Currency AS currency,d.TransferId AS transferId,
        CASE WHEN t.State IN ('Settled','Rejected','Returned') THEN t.State ELSE 'Pending' END AS status
   FROM dbo.PaymentIntentDispositions d JOIN dbo.PaymentIntents i ON d.IntentId=i.Id
   JOIN dbo.Transfers t ON t.Id=d.TransferId
   WHERE d.IntentId=@intent AND i.RequestOwner=@owner FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
 SELECT NULLIF(@json,'');
END;
GO
CREATE OR ALTER PROCEDURE dbo.CreatePaymentIntentDisposition @intent uniqueidentifier,@owner varchar(200),
 @key uniqueidentifier,@kind varchar(8),@hostAccount bigint=NULL AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @original uniqueidentifier,@prior uniqueidentifier,@id uniqueidentifier,@transfer uniqueidentifier,
         @payerId varchar(16),@destinationId varchar(16),@priorDestination varchar(16),@priorKind varchar(8),
         @merchantNumber bigint,@merchantId varchar(16),@merchantOwner varchar(200),@destinationNumber bigint,
         @amount bigint,@status int=200,@error nvarchar(160),@lock nvarchar(255),
         @client varchar(128),@allowPayout bit;
 IF @kind NOT IN ('Refund','Payout') THROW 51013,'Unsupported payment disposition.',1;
 SELECT @client=ClientId,@allowPayout=AllowPayout FROM dbo.PaymentMerchants
  WHERE CONCAT('service:',ClientId)=@owner COLLATE Latin1_General_100_BIN2
   AND DATALENGTH(CONCAT('service:',ClientId))=DATALENGTH(@owner);
 IF @client IS NULL OR (@kind='Payout' AND @allowPayout=0) BEGIN
  SELECT 403 AS StatusCode,N'Merchant is not entitled to this action.' AS Error;
  RETURN;
 END;
 BEGIN TRY
  BEGIN TRANSACTION;
  -- Request lock first, intent lock second. Semantic replays under another key add only an alias.
  SET @lock='disposition-request:'+CONVERT(varchar(64),HASHBYTES('SHA2_256',CONCAT(@owner,':',CONVERT(varchar(36),@key))),2);
  EXEC dbo.LockLabResource @lock;
  SET @lock='intent:'+LOWER(REPLACE(CONVERT(varchar(36),@intent),'-',''));
  EXEC dbo.LockLabResource @lock;
  SELECT @original=i.TransferId,@amount=i.Amount,@merchantId=i.PayeeId
   FROM dbo.PaymentIntents i WHERE i.Id=@intent AND i.RequestOwner=@owner AND i.MerchantClientId=@client;
  IF @amount IS NULL SET @status=404;
  ELSE BEGIN
   SELECT @payerId=t.FromId FROM dbo.Transfers t
    WHERE t.Id=@original AND t.State='Settled' AND t.ToId=@merchantId AND t.Amount=@amount;
   SELECT @merchantNumber=a.AccountNumber,@merchantOwner=a.OwnerKey FROM dbo.Accounts a WHERE a.Id=@merchantId;
   IF @payerId IS NULL BEGIN
    SET @status=409;
    SET @error='The original hosted payment has not settled.';
   END ELSE BEGIN
    IF @kind='Refund'
     SELECT @destinationId=a.Id,@destinationNumber=a.AccountNumber FROM dbo.Accounts a WHERE a.Id=@payerId;
    ELSE
     SELECT @destinationId=a.Id,@destinationNumber=a.AccountNumber
      FROM dbo.PaymentMerchantPayoutAccounts p JOIN dbo.Accounts a ON a.Id=p.AccountId
      WHERE p.ClientId=@client AND a.AccountNumber=@hostAccount;
    IF @destinationId IS NULL OR @destinationId=@merchantId BEGIN
     SET @status=409;
     SET @error='The destination is not an eligible bank account.';
    END ELSE BEGIN
     SELECT @prior=r.DispositionId FROM dbo.PaymentIntentDispositionRequests r
      WHERE r.RequestOwner=@owner AND r.RequestKey=@key;
     SELECT @id=d.Id,@priorKind=d.Kind,@priorDestination=d.DestinationId
      FROM dbo.PaymentIntentDispositions d WHERE d.IntentId=@intent;
     IF (@prior IS NOT NULL AND (@id IS NULL OR @prior<>@id)) OR
        (@id IS NOT NULL AND (@priorKind<>@kind OR @priorDestination<>@destinationId))
     BEGIN
      SET @status=409;
      SET @error='This payment or key already has a different disposition.';
     END ELSE BEGIN
      IF @id IS NULL BEGIN
       DECLARE @transferKey uniqueidentifier=NEWID();
       EXEC dbo.CreateBankTransfer @transferKey,@amount,'normal',@merchantNumber,@destinationNumber,@merchantOwner,
        @transferId=@transfer OUTPUT,@transferError=@error OUTPUT,@returnRows=0,@merchantMovement=1;
       IF @transfer IS NULL OR @error IS NOT NULL SET @status=409;
       ELSE BEGIN
        SET @id=NEWID();
        INSERT dbo.PaymentIntentDispositions(Id,IntentId,Kind,DestinationId,TransferId)
         VALUES(@id,@intent,@kind,@destinationId,@transfer);
        SET @status=202;
       END;
      END;
      IF @status IN (200,202) AND @prior IS NULL
       INSERT dbo.PaymentIntentDispositionRequests(RequestOwner,RequestKey,DispositionId) VALUES(@owner,@key,@id);
     END;
    END;
   END;
  END;
  COMMIT TRANSACTION;
 END TRY
 BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  THROW;
 END CATCH;
 SELECT @status,@error;
END;
GO
CREATE OR ALTER PROCEDURE dbo.IsHostedPaymentTransfer @transfer uniqueidentifier AS
BEGIN
 SET NOCOUNT ON;
 SELECT CAST(CASE WHEN EXISTS(SELECT 1 FROM dbo.PaymentIntents WHERE TransferId=@transfer)
  OR EXISTS(SELECT 1 FROM dbo.PaymentIntentDispositions WHERE TransferId=@transfer)
  THEN 1 ELSE 0 END AS bit);
END;
GO
GRANT EXECUTE ON OBJECT::dbo.ReadPaymentIntentDisposition TO lab_bank;
GRANT EXECUTE ON OBJECT::dbo.CreatePaymentIntentDisposition TO lab_bank;
GRANT EXECUTE ON OBJECT::dbo.IsHostedPaymentTransfer TO lab_bank;
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.PaymentIntentDispositions TO lab_bank;
DENY INSERT, UPDATE, DELETE ON OBJECT::dbo.PaymentIntentDispositionRequests TO lab_bank;
GO
