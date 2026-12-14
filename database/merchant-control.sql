USE master;
GO
IF SUSER_ID('lab_merchant_control') IS NULL
 CREATE LOGIN lab_merchant_control WITH PASSWORD='$(BANK_MERCHANT_CONTROL_DB_PASSWORD)', CHECK_POLICY=ON;
GO
USE BankLab;
GO
IF USER_ID('lab_merchant_control') IS NULL CREATE USER lab_merchant_control FOR LOGIN lab_merchant_control;
IF OBJECT_ID('dbo.MerchantApplications','U') IS NULL
BEGIN
 CREATE TABLE dbo.MerchantApplications(
   Id uniqueidentifier NOT NULL CONSTRAINT PK_MerchantApplications PRIMARY KEY,
   OwnerKey varchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL,
   OwnerUsername nvarchar(128) NOT NULL,
   Name nvarchar(80) NOT NULL,
   OAuthClientId varchar(63) COLLATE Latin1_General_100_BIN2 NOT NULL UNIQUE,
   ReturnUrl nvarchar(400) COLLATE Latin1_General_100_BIN2 NOT NULL,
   PayeeId varchar(16) NOT NULL REFERENCES dbo.Accounts(Id),
   Status varchar(12) NOT NULL CHECK(Status IN('Pending','Approved','Rejected')),
   CredentialStatus varchar(20) NOT NULL CHECK(CredentialStatus IN('NotIssued','Active','Revoked','RecoveryRequired')),
   CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
   ReviewedAt datetime2 NULL,
   ReviewReason nvarchar(200) NULL,
   IssuedAt datetime2 NULL,
   CredentialLease uniqueidentifier NULL,
   CredentialLeaseUntil datetime2 NULL,
   CredentialAction varchar(6) NULL,
   DevLoopback bit NOT NULL DEFAULT 0
 );
 CREATE INDEX IX_MerchantApplications_Owner ON dbo.MerchantApplications(OwnerKey,CreatedAt DESC);
 CREATE UNIQUE INDEX IX_MerchantApplications_ApprovedPayee ON dbo.MerchantApplications(PayeeId) WHERE Status='Approved';
 CREATE TABLE dbo.MerchantApplicationAudit(
   Id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,ApplicationId uniqueidentifier NOT NULL REFERENCES dbo.MerchantApplications(Id),
   Actor varchar(200) COLLATE Latin1_General_100_BIN2 NOT NULL,Action varchar(24) NOT NULL,
   CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
 );
END;
GO
-- Local fixture only, available exclusively to the seeded Bank developer.
IF NOT EXISTS(SELECT 1 FROM dbo.Accounts WHERE AccountNumber=299999999784)
 INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,OwnerKey)
 VALUES('demo-dev-payee',0,299999999784,N'Demo developer merchant','B','user:35000000-0000-4000-8000-000000000001');
GO
CREATE OR ALTER PROCEDURE dbo.MerchantPortalCommand
 @action varchar(24),@actor varchar(200),@developer bit=0,@operator bit=0,@username nvarchar(128)=NULL,
 @id uniqueidentifier=NULL,@name nvarchar(80)=NULL,@clientId varchar(63)=NULL,@returnUrl nvarchar(400)=NULL,
 @receivingAccount bigint=NULL,@reason nvarchar(200)=NULL,@credentialAction varchar(6)=NULL,
 @lease uniqueidentifier=NULL,@success bit=0,@devLoopback bit=0
WITH EXECUTE AS OWNER
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 DECLARE @code int=200,@json nvarchar(max),@error nvarchar(200),@now datetime2=SYSUTCDATETIME(),
         @owner varchar(200),@state varchar(12),@credentialState varchar(20),@payee varchar(16);
 IF @actor IS NULL OR @actor NOT LIKE 'user:%' OR (@developer=0 AND @operator=0)
 BEGIN SELECT 403 AS StatusCode,N'{"error":"Developer portal access is required."}' AS Body; RETURN; END;

 IF @action='list'
 BEGIN
  SET @json=(SELECT JSON_QUERY(COALESCE((SELECT TOP(100)
    a.Id AS id,a.Name AS name,a.OAuthClientId AS clientId,a.ReturnUrl AS returnUrl,CONVERT(varchar(20),b.AccountNumber) AS receivingAccount,
    a.Status AS status,a.CredentialStatus AS credentialStatus,CONVERT(varchar(33),a.CreatedAt,126)+'Z' AS createdAt,
    CONVERT(varchar(33),a.ReviewedAt,126)+'Z' AS reviewedAt, a.ReviewReason AS reason,
    CONVERT(varchar(33),a.IssuedAt,126)+'Z' AS issuedAt,a.OwnerUsername AS ownerUsername,
    JSON_QUERY(N'["intents:create","intents:read","intents:refund"]') AS roles
   FROM dbo.MerchantApplications a JOIN dbo.Accounts b ON b.Id=a.PayeeId
   WHERE @operator=1 OR a.OwnerKey=@actor ORDER BY CASE WHEN @operator=1 AND a.Status='Pending' THEN 0 ELSE 1 END,a.CreatedAt DESC,a.Id FOR JSON PATH),N'[]')) AS apps
   FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 END
 ELSE
 BEGIN
  BEGIN TRY
  BEGIN TRANSACTION;
  -- Lock registration before taking application row locks; the nested registry proc
  -- uses the same transaction lock, so approvals and competing applications serialize.
  IF @action IN('submit','approve','register') EXEC dbo.LockLabResource 'merchant-registration';
  IF @action='submit'
  BEGIN
   IF @developer=0 BEGIN SET @code=403; SET @error=N'Developer role is required.'; END
   ELSE IF NULLIF(TRIM(@name),N'') IS NULL OR NULLIF(TRIM(@username),N'') IS NULL
    OR @clientId IS NULL OR @clientId NOT LIKE '%-checkout' OR @clientId COLLATE Latin1_General_100_BIN2 LIKE '%[^a-z0-9-]%'
    OR @clientId COLLATE Latin1_General_100_BIN2 NOT LIKE '[a-z]%' OR @returnUrl IS NULL OR @receivingAccount IS NULL
   BEGIN SET @code=400; SET @error=N'Provide a name, client ID, exact return URL, and receiving account.'; END
   ELSE
   BEGIN
    SELECT @payee=Id FROM dbo.Accounts WHERE AccountNumber=@receivingAccount AND OwnerKey=@actor;
    IF @payee IS NULL BEGIN SET @code=400; SET @error=N'Choose a settled Bank account you own.'; END
    ELSE IF EXISTS(SELECT 1 FROM dbo.MerchantApplications WHERE OAuthClientId=@clientId)
         OR EXISTS(SELECT 1 FROM dbo.PaymentMerchants WHERE ClientId=@clientId OR PayeeId=@payee)
    BEGIN SET @code=409; SET @error=N'This client ID or receiving account cannot be registered.'; END
    ELSE
    BEGIN
     SET @id=NEWID();
     INSERT dbo.MerchantApplications(Id,OwnerKey,OwnerUsername,Name,OAuthClientId,ReturnUrl,PayeeId,Status,CredentialStatus,DevLoopback)
     VALUES(@id,@actor,@username,@name,@clientId,@returnUrl,@payee,'Pending','NotIssued',@devLoopback);
     INSERT dbo.MerchantApplicationAudit(ApplicationId,Actor,Action) VALUES(@id,@actor,'submit');
     SET @code=201;
    END;
   END;
  END
  ELSE
  BEGIN
   SELECT @owner=OwnerKey,@state=Status,@credentialState=CredentialStatus,@payee=PayeeId,
          @clientId=OAuthClientId,@returnUrl=ReturnUrl,@devLoopback=DevLoopback
   FROM dbo.MerchantApplications WITH(UPDLOCK) WHERE Id=@id;
   IF @owner IS NULL BEGIN SET @code=404; SET @error=N'Merchant application not found.'; END
   ELSE IF @action IN('approve','reject')
   BEGIN
    IF @operator=0 BEGIN SET @code=403; SET @error=N'Merchant operator role is required.'; END
    ELSE IF @owner=@actor BEGIN SET @code=403; SET @error=N'An operator cannot review their own application.'; END
    ELSE IF @state<>'Pending' BEGIN SET @code=409; SET @error=N'This application has already been reviewed.'; END
    ELSE
    BEGIN
     IF @action='approve' AND (NOT EXISTS(SELECT 1 FROM dbo.Accounts WHERE Id=@payee AND OwnerKey=@owner)
         OR EXISTS(SELECT 1 FROM dbo.PaymentMerchants WHERE ClientId=@clientId OR PayeeId=@payee)
         OR EXISTS(SELECT 1 FROM dbo.MerchantApplications WHERE PayeeId=@payee AND Status='Approved'))
     BEGIN SET @code=409; SET @error=N'This receiving account or client ID is no longer available for approval.'; END
     ELSE
     BEGIN
      UPDATE dbo.MerchantApplications SET Status=IIF(@action='approve','Approved','Rejected'),
       ReviewReason=@reason,ReviewedAt=@now WHERE Id=@id;
      INSERT dbo.MerchantApplicationAudit(ApplicationId,Actor,Action) VALUES(@id,@actor,@action);
     END;
    END;
   END
   ELSE IF @owner<>@actor OR @developer=0
   BEGIN SET @code=404; SET @error=N'Merchant application not found.'; END
   ELSE IF @action='credentials-begin'
   BEGIN
    IF @state<>'Approved'
     OR @credentialAction IS NULL
     OR NOT ((@credentialAction='issue' AND @credentialState IN('NotIssued','Revoked'))
      OR (@credentialAction IN('rotate','revoke') AND @credentialState IN('Active','RecoveryRequired')))
    BEGIN SET @code=409; SET @error=N'This credential action is not available in the current state.'; END
    ELSE IF EXISTS(SELECT 1 FROM dbo.MerchantApplications WHERE Id=@id AND CredentialLeaseUntil>@now)
    BEGIN SET @code=409; SET @error=N'A credential change is already in progress.'; END
    ELSE
    BEGIN
     SET @lease=NEWID();
     UPDATE dbo.MerchantApplications SET CredentialLease=@lease,CredentialLeaseUntil=DATEADD(second,90,@now),
       CredentialAction=@credentialAction,CredentialStatus='RecoveryRequired' WHERE Id=@id;
     UPDATE dbo.PaymentMerchants SET CheckoutEnabled=0 WHERE ClientId=@clientId AND PayeeId=@payee;
     INSERT dbo.MerchantApplicationAudit(ApplicationId,Actor,Action) VALUES(@id,@actor,CONCAT('start:',@credentialAction));
     SET @json=(SELECT @id AS id,@lease AS lease,@clientId AS clientId,@returnUrl AS returnUrl FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
    END;
   END
   ELSE IF @action IN('register','credentials-finish')
   BEGIN
    -- Protect the transition against an old worker or duplicate HTTP result.
    SELECT @credentialAction=CredentialAction FROM dbo.MerchantApplications
     WHERE Id=@id AND CredentialLease=@lease AND CredentialLeaseUntil>@now AND Status='Approved';
    IF @@ROWCOUNT<>1 BEGIN SET @code=409; SET @error=N'This credential lease is no longer active.'; END
    ELSE IF @action='register'
    BEGIN
     SELECT @receivingAccount=AccountNumber FROM dbo.Accounts WHERE Id=@payee AND OwnerKey=@owner;
     IF @receivingAccount IS NULL OR @credentialAction NOT IN('issue','rotate')
     BEGIN SET @code=409; SET @error=N'This account or credential action cannot be registered.'; END
     ELSE
     BEGIN
      EXEC dbo.RegisterPaymentMerchant @clientId=@clientId,@payeeAccount=@receivingAccount,@returnUrl=@returnUrl,
        @allowPayout=0,@allowLoopbackHttp=@devLoopback,@suppressResult=1;
      UPDATE dbo.PaymentMerchants SET CheckoutEnabled=0 WHERE ClientId=@clientId AND PayeeId=@payee;
     END;
    END
    ELSE
    BEGIN
     UPDATE dbo.MerchantApplications
     SET CredentialStatus=CASE WHEN @success=0 THEN 'RecoveryRequired'
          WHEN @credentialAction='revoke' THEN 'Revoked' ELSE 'Active' END,
         IssuedAt=CASE WHEN @success=1 AND @credentialAction<>'revoke' THEN @now ELSE IssuedAt END,
         CredentialLease=NULL,CredentialLeaseUntil=NULL,CredentialAction=NULL
     WHERE Id=@id;
     UPDATE dbo.PaymentMerchants SET CheckoutEnabled=IIF(@success=1 AND @credentialAction<>'revoke',1,0)
      WHERE ClientId=@clientId AND PayeeId=@payee;
     INSERT dbo.MerchantApplicationAudit(ApplicationId,Actor,Action)
     VALUES(@id,@actor,CONCAT(IIF(@success=1,'finish:','failed:'),@credentialAction));
    END;
   END
   ELSE BEGIN SET @code=400; SET @error=N'Unknown portal action.'; END;
  END;
  COMMIT TRANSACTION;
  END TRY
  BEGIN CATCH
   IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
   THROW;
  END CATCH;
  IF @code<300 AND @json IS NULL
   SET @json=(SELECT a.Id AS id,a.Name AS name,a.OAuthClientId AS clientId,a.ReturnUrl AS returnUrl,
     CONVERT(varchar(20),b.AccountNumber) AS receivingAccount,a.Status AS status,a.CredentialStatus AS credentialStatus,
     CONVERT(varchar(33),a.CreatedAt,126)+'Z' AS createdAt,CONVERT(varchar(33),a.ReviewedAt,126)+'Z' AS reviewedAt,
     a.ReviewReason AS reason,CONVERT(varchar(33),a.IssuedAt,126)+'Z' AS issuedAt,a.OwnerUsername AS ownerUsername,
     JSON_QUERY(N'["intents:create","intents:read","intents:refund"]') AS roles
    FROM dbo.MerchantApplications a JOIN dbo.Accounts b ON b.Id=a.PayeeId WHERE a.Id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 END;
 IF @error IS NOT NULL SET @json=(SELECT @error AS error FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 SELECT @code AS StatusCode,COALESCE(@json,N'{}') AS Body;
END;
GO
GRANT EXECUTE ON OBJECT::dbo.MerchantPortalCommand TO lab_merchant_control;
GO
-- The Bank runtime SQL account has broad legacy data roles for the core ledger.
-- Explicitly exclude the portal control data and review/audit write path.
DENY SELECT, INSERT, UPDATE, DELETE ON OBJECT::dbo.MerchantApplications TO lab_bank;
DENY SELECT, INSERT, UPDATE, DELETE ON OBJECT::dbo.MerchantApplicationAudit TO lab_bank;
DENY EXECUTE ON OBJECT::dbo.MerchantPortalCommand TO lab_bank;
GO
